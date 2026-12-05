const fs = require('fs');
const path = require('path');

/**
 * electron-builder afterPack hook:
 * Wraps the Linux Electron binary so both AppImage, .deb, and .tar.gz
 * automatically prioritize native host system libraries (fixing CachyOS/Arch symbol & Wayland conflicts)
 * and pass safe software-rendering & sandbox flags before Chromium initializes.
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') {
    return;
  }

  const appOutDir = context.appOutDir;
  const execName = context.packager.executableName || 'multichat-overlay';
  const origBin = path.join(appOutDir, execName);
  const realBin = path.join(appOutDir, `${execName}.bin`);

  if (!fs.existsSync(origBin)) {
    console.warn(`[afterPack] Linux binary not found at ${origBin}`);
    return;
  }

  // Remove bundled Wayland/EGL libs if any exist in appOutDir/usr/lib to avoid Mesa conflicts on CachyOS
  const usrLibDir = path.join(appOutDir, 'usr', 'lib');
  if (fs.existsSync(usrLibDir)) {
    for (const file of fs.readdirSync(usrLibDir)) {
      if (/^lib(wayland|EGL|GLX|gbm|drm|stdc\+\+)/i.test(file)) {
        fs.unlinkSync(path.join(usrLibDir, file));
      }
    }
  }

  fs.renameSync(origBin, realBin);
  fs.chmodSync(realBin, 0o755);

  const wrapperScript = `#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"

# Prioritize native host libraries (/usr/lib on CachyOS/Arch, /usr/lib64 on Fedora, multiarch on Debian/Ubuntu)
# so AppImage's bundled fallback libs never override modern Mesa/GTK/glibc on rolling-release distros.
SYS_LIBS="/usr/lib:/usr/lib64:/usr/lib/x86_64-linux-gnu:/lib/x86_64-linux-gnu"
if [ -n "$APPDIR" ] && [ -d "$APPDIR/usr/lib" ]; then
  export LD_LIBRARY_PATH="\${SYS_LIBS}:\${HERE}:\${APPDIR}/usr/lib"
else
  export LD_LIBRARY_PATH="\${SYS_LIBS}:\${HERE}\${LD_LIBRARY_PATH:+:\${LD_LIBRARY_PATH}}"
fi

# Detect user-supplied ozone flag
HAS_OZONE=0
for arg in "$@"; do
  case "$arg" in
    --ozone-platform*) HAS_OZONE=1 ;;
  esac
done

OZONE_ARGS=""
if [ "$HAS_OZONE" -eq 0 ]; then
  if [ -n "$DISPLAY" ]; then
    export GDK_BACKEND=x11
    OZONE_ARGS="--ozone-platform=x11"
  elif [ -n "$WAYLAND_DISPLAY" ]; then
    OZONE_ARGS="--ozone-platform=wayland"
  fi
fi

# Default to rock-solid CPU Skia rendering on Linux to prevent black windows on Wayland + NVIDIA/Mesa.
# Users can opt into hardware GPU if desired via MULTICHAT_ENABLE_GPU=1.
GPU_ARGS="--disable-gpu --disable-gpu-compositing --disable-gpu-sandbox"
if [ "$MULTICHAT_ENABLE_GPU" = "1" ]; then
  GPU_ARGS="--disable-gpu-sandbox --disable-features=Vulkan"
fi

exec "$HERE/${execName}.bin" \\
  --no-sandbox \\
  --disable-setuid-sandbox \\
  --disable-dev-shm-usage \\
  $OZONE_ARGS \\
  $GPU_ARGS \\
  "$@"
`;

  fs.writeFileSync(origBin, wrapperScript, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(origBin, 0o755);
  console.log(`[afterPack] Wrapped Linux executable: ${execName} -> ${execName}.bin`);
};
