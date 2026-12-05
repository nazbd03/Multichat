const https = require('https');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const packageJson = require('../package.json');

const GITHUB_REPO = 'nazbd03/Multichat';
const CURRENT_VERSION = packageJson.version || '1.0.0';

let updateInProgress = false;

function isUpdateInProgress() {
  return updateInProgress;
}

function setUpdateInProgress(val) {
  updateInProgress = Boolean(val);
}

function isNewerVersion(latest, current) {
  const clean = v => (v || '').toString().replace(/^v/i, '').trim().split(/[-+]/)[0].split('.').map(x => parseInt(x, 10) || 0);
  const [lMaj = 0, lMin = 0, lPatch = 0] = clean(latest);
  const [cMaj = 0, cMin = 0, cPatch = 0] = clean(current);
  if (lMaj > cMaj) return true;
  if (lMaj < cMaj) return false;
  if (lMin > cMin) return true;
  if (lMin < cMin) return false;
  return lPatch > cPatch;
}

function isRunningAsLinuxAppImage() {
  return process.platform === 'linux' && Boolean(process.env.APPIMAGE);
}

function isDirectoryWritable(dirPath) {
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function getTargetExecutablePath() {
  if (process.platform === 'win32') {
    // 1. Electron-builder NSIS Portable sets PORTABLE_EXECUTABLE_FILE to the outer .exe
    if (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE)) {
      return process.env.PORTABLE_EXECUTABLE_FILE;
    }

    // 2. Unpacked or installed Electron .exe (avoid electron.exe/node.exe in dev mode and temp dir)
    const execPath = process.execPath || '';
    const execBase = path.basename(execPath).toLowerCase();
    const tmpRoot = os.tmpdir().toLowerCase();
    if (
      execPath.toLowerCase().endsWith('.exe') &&
      execBase !== 'electron.exe' &&
      execBase !== 'node.exe' &&
      !execPath.toLowerCase().startsWith(tmpRoot) &&
      fs.existsSync(execPath)
    ) {
      return execPath;
    }

    // 3. Common standalone locations
    const candidates = [
      path.join(process.cwd(), 'Multistream.Chat.exe'),
      path.join(process.cwd(), 'Multistream Chat.exe'),
      path.join(process.cwd(), 'Multichat Overlay.exe'),
      path.join(os.homedir(), 'Desktop', 'Multistream.Chat.exe'),
      path.join(os.homedir(), 'Downloads', 'Multistream.Chat.exe')
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand)) {
        return cand;
      }
    }

    const desktopDir = path.join(os.homedir(), 'Desktop');
    if (fs.existsSync(desktopDir)) {
      return path.join(desktopDir, 'Multistream.Chat.exe');
    }
    return path.join(os.homedir(), 'Multistream.Chat.exe');
  }

  if (process.platform === 'linux') {
    if (process.env.APPIMAGE && fs.existsSync(process.env.APPIMAGE)) {
      return process.env.APPIMAGE;
    }

    const execPath = process.execPath || '';
    const execBase = path.basename(execPath).toLowerCase();
    if (
      execPath &&
      execBase !== 'electron' &&
      execBase !== 'node' &&
      !execPath.startsWith('/tmp/') &&
      isDirectoryWritable(path.dirname(execPath))
    ) {
      return execPath;
    }

    const downloadsDir = path.join(os.homedir(), 'Downloads');
    if (fs.existsSync(downloadsDir)) {
      return path.join(downloadsDir, 'Multistream.Chat.AppImage');
    }
    return path.join(os.homedir(), 'Multistream.Chat.AppImage');
  }

  return process.execPath;
}

function selectPlatformAssets(assets, tag) {
  const list = Array.isArray(assets) ? assets : [];
  const winAsset =
    list.find(a => (a.name || '').toLowerCase() === 'multistream.chat.exe') ||
    list.find(a => {
      const n = (a.name || '').toLowerCase();
      return n.endsWith('.exe') && !n.includes('uninstall') && !n.endsWith('.blockmap');
    }) ||
    null;

  const appImageAsset =
    list.find(a => (a.name || '').toLowerCase() === 'multistream.chat.appimage') ||
    list.find(a => (a.name || '').toLowerCase().endsWith('.appimage')) ||
    null;

  const debAsset =
    list.find(a => (a.name || '').toLowerCase() === 'multistream.chat.deb') ||
    list.find(a => (a.name || '').toLowerCase().endsWith('.deb')) ||
    null;

  const tarAsset =
    list.find(a => (a.name || '').toLowerCase().endsWith('.tar.gz')) ||
    null;

  const fallbackReleaseUrl = tag
    ? `https://github.com/${GITHUB_REPO}/releases/tag/${tag}`
    : `https://github.com/${GITHUB_REPO}/releases`;

  if (process.platform === 'linux') {
    const runningAppImage = isRunningAsLinuxAppImage();
    const targetDirWritable = runningAppImage && isDirectoryWritable(path.dirname(process.env.APPIMAGE));
    // Prefer AppImage if running as AppImage or if AppImage exists; otherwise .deb or .tar.gz
    const primaryAsset = runningAppImage
      ? (appImageAsset || debAsset || tarAsset)
      : (appImageAsset || debAsset || tarAsset);

    const canAutoUpdate = Boolean(appImageAsset && runningAppImage && targetDirWritable);
    return {
      platform: 'linux',
      canAutoUpdate,
      hasExeAsset: canAutoUpdate,
      assetName: primaryAsset ? primaryAsset.name : null,
      assetLabel: appImageAsset ? '.AppImage' : (debAsset ? '.deb' : '.tar.gz'),
      downloadUrl: primaryAsset ? primaryAsset.browser_download_url : fallbackReleaseUrl,
      winDownloadUrl: winAsset ? winAsset.browser_download_url : null,
      linuxAppImageUrl: appImageAsset ? appImageAsset.browser_download_url : null,
      linuxDebUrl: debAsset ? debAsset.browser_download_url : null,
      linuxTarUrl: tarAsset ? tarAsset.browser_download_url : null
    };
  }

  // Default: Windows (win32) and others
  const isWin = process.platform === 'win32';
  const canAutoUpdate = Boolean(isWin && winAsset);
  return {
    platform: process.platform,
    canAutoUpdate,
    hasExeAsset: Boolean(winAsset),
    assetName: winAsset ? winAsset.name : null,
    assetLabel: '.exe',
    downloadUrl: winAsset ? winAsset.browser_download_url : fallbackReleaseUrl,
    winDownloadUrl: winAsset ? winAsset.browser_download_url : null,
    linuxAppImageUrl: appImageAsset ? appImageAsset.browser_download_url : null,
    linuxDebUrl: debAsset ? debAsset.browser_download_url : null,
    linuxTarUrl: tarAsset ? tarAsset.browser_download_url : null
  };
}

function checkHeadExists(url) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(url);
      const req = https.request({
        hostname: parsed.hostname,
        path: parsed.pathname + parsed.search,
        method: 'HEAD',
        headers: { 'User-Agent': 'Multichat-Overlay-App' },
        timeout: 5000
      }, (res) => {
        res.resume();
        // GitHub release assets return 302 redirect to objects.githubusercontent.com when they exist, 404 when missing
        resolve(res.statusCode >= 200 && res.statusCode < 400);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    } catch (_) {
      resolve(false);
    }
  });
}

// Rate-limit-free HTML redirect fallback when api.github.com returns 403/429
function checkForUpdatesViaHtmlRedirect() {
  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'github.com',
      path: `/${GITHUB_REPO}/releases/latest`,
      method: 'GET',
      headers: {
        'User-Agent': 'Multichat-Overlay-App',
        'Accept': 'text/html'
      },
      timeout: 7000
    }, async (res) => {
      res.resume();
      try {
        const location = res.headers.location || '';
        const tagMatch = location.match(/\/releases\/tag\/([^/?#]+)/i);
        if (!tagMatch || !tagMatch[1]) {
          return resolve({
            updateAvailable: false,
            currentVersion: CURRENT_VERSION,
            error: 'No se pudo obtener la última versión desde GitHub'
          });
        }

        const latestTag = decodeURIComponent(tagMatch[1]);
        const hasUpdate = isNewerVersion(latestTag, CURRENT_VERSION);
        const htmlUrl = `https://github.com/${GITHUB_REPO}/releases/tag/${latestTag}`;

        const syntheticAssets = [];
        const exeUrl = `https://github.com/${GITHUB_REPO}/releases/download/${latestTag}/Multistream.Chat.exe`;
        const appImageUrl = `https://github.com/${GITHUB_REPO}/releases/download/${latestTag}/Multistream.Chat.AppImage`;
        const debUrl = `https://github.com/${GITHUB_REPO}/releases/download/${latestTag}/Multistream.Chat.deb`;

        if (process.platform === 'linux') {
          const [hasAppImage, hasDeb] = await Promise.all([
            checkHeadExists(appImageUrl),
            checkHeadExists(debUrl)
          ]);
          if (hasAppImage) syntheticAssets.push({ name: 'Multistream.Chat.AppImage', browser_download_url: appImageUrl });
          if (hasDeb) syntheticAssets.push({ name: 'Multistream.Chat.deb', browser_download_url: debUrl });
        } else {
          const hasExe = await checkHeadExists(exeUrl);
          if (hasExe) syntheticAssets.push({ name: 'Multistream.Chat.exe', browser_download_url: exeUrl });
        }

        const assetInfo = selectPlatformAssets(syntheticAssets, latestTag);

        resolve({
          updateAvailable: hasUpdate,
          currentVersion: CURRENT_VERSION,
          latestVersion: latestTag,
          releaseName: `Multichat ${latestTag}`,
          releaseNotes: 'Consulta las notas completas en GitHub Releases.',
          htmlUrl,
          publishedAt: null,
          ...assetInfo
        });
      } catch (err) {
        resolve({
          updateAvailable: false,
          currentVersion: CURRENT_VERSION,
          error: err.message
        });
      }
    });

    req.on('error', (err) => {
      resolve({
        updateAvailable: false,
        currentVersion: CURRENT_VERSION,
        error: err.message
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({
        updateAvailable: false,
        currentVersion: CURRENT_VERSION,
        error: 'Tiempo de espera agotado al conectar con GitHub'
      });
    });

    req.end();
  });
}

function checkForUpdates() {
  return new Promise((resolve) => {
    const options = {
      hostname: 'api.github.com',
      path: `/repos/${GITHUB_REPO}/releases/latest`,
      method: 'GET',
      headers: {
        'User-Agent': 'Multichat-Overlay-App',
        'Accept': 'application/vnd.github.v3+json',
        'Cache-Control': 'no-cache'
      },
      timeout: 8000
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', async () => {
        try {
          if (res.statusCode === 404) {
            return resolve({
              updateAvailable: false,
              currentVersion: CURRENT_VERSION,
              message: 'Aún no hay releases publicadas en GitHub'
            });
          }

          // Fallback to direct GitHub redirect if API rate limit (403/429) or gateway issue
          if (res.statusCode === 403 || res.statusCode === 429 || res.statusCode >= 500) {
            const fallbackResult = await checkForUpdatesViaHtmlRedirect();
            return resolve(fallbackResult);
          }

          if (res.statusCode !== 200) {
            return resolve({
              updateAvailable: false,
              currentVersion: CURRENT_VERSION,
              error: `GitHub API respondió con código ${res.statusCode}`
            });
          }

          const release = JSON.parse(data);
          const latestTag = release.tag_name || release.name || '';
          const hasUpdate = isNewerVersion(latestTag, CURRENT_VERSION);
          const assetInfo = selectPlatformAssets(release.assets, latestTag);

          resolve({
            updateAvailable: hasUpdate,
            currentVersion: CURRENT_VERSION,
            latestVersion: latestTag,
            releaseName: release.name || latestTag,
            releaseNotes: release.body || 'Sin descripción',
            htmlUrl: release.html_url || `https://github.com/${GITHUB_REPO}/releases`,
            publishedAt: release.published_at,
            ...assetInfo
          });
        } catch (e) {
          const fallbackResult = await checkForUpdatesViaHtmlRedirect();
          resolve(fallbackResult);
        }
      });
    });

    req.on('error', async () => {
      const fallbackResult = await checkForUpdatesViaHtmlRedirect();
      resolve(fallbackResult);
    });

    req.on('timeout', () => {
      req.destroy();
      checkForUpdatesViaHtmlRedirect().then(resolve);
    });

    req.end();
  });
}

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    let redirectCount = 0;

    function get(currentUrl) {
      if (redirectCount > 8) {
        return reject(new Error('Demasiadas redirecciones al descargar actualización.'));
      }
      try {
        const parsed = new URL(currentUrl);
        const client = parsed.protocol === 'https:' ? https : http;

        const req = client.get(currentUrl, {
          headers: {
            'User-Agent': 'Multichat-Overlay-App',
            'Accept': 'application/octet-stream, */*'
          },
          timeout: 30000
        }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            redirectCount++;
            const nextUrl = new URL(res.headers.location, currentUrl).toString();
            return get(nextUrl);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`Error al descargar archivo: HTTP ${res.statusCode}`));
          }

          const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
          let receivedBytes = 0;

          const fileStream = fs.createWriteStream(destPath);
          res.on('data', chunk => {
            receivedBytes += chunk.length;
            if (onProgress && totalBytes > 0) {
              onProgress(Math.min(100, Math.round((receivedBytes / totalBytes) * 100)));
            }
          });

          res.on('error', err => {
            fileStream.destroy();
            fs.unlink(destPath, () => {});
            reject(err);
          });

          res.pipe(fileStream);
          fileStream.on('finish', () => {
            fileStream.close(() => {
              // Verify downloaded file is not empty/corrupt HTML error page
              try {
                const stat = fs.statSync(destPath);
                if (stat.size < 1024 * 100) {
                  fs.unlink(destPath, () => {});
                  return reject(new Error('El archivo descargado está incompleto o corrupto.'));
                }
                resolve(destPath);
              } catch (statErr) {
                reject(statErr);
              }
            });
          });
          fileStream.on('error', err => {
            fs.unlink(destPath, () => {});
            reject(err);
          });
        });

        req.on('timeout', () => {
          req.destroy(new Error('Tiempo de espera agotado durante la descarga.'));
        });

        req.on('error', err => {
          fs.unlink(destPath, () => {});
          reject(err);
        });
      } catch (err) {
        reject(err);
      }
    }

    get(url);
  });
}

function applyInPlaceUpdate(downloadedFilePath, targetFilePath, currentPid = process.pid) {
  if (process.platform === 'linux') {
    const shPath = path.join(os.tmpdir(), `multichat_updater_${Date.now()}.sh`);
    const logPath = path.join(os.tmpdir(), 'multichat_updater.log');

    const shContent = `#!/bin/sh
LOG="$MULTICHAT_LOG"
SRC="$MULTICHAT_SRC"
DEST="$MULTICHAT_DEST"
PID="$MULTICHAT_PID"

echo "[$(date)] === Iniciando actualizador Multichat Linux ===" > "$LOG"
echo "[$(date)] PID: $PID | SRC: $SRC | DEST: $DEST" >> "$LOG"

# 1. Esperar cierre limpio del proceso actual (hasta 8s)
i=0
while [ $i -lt 8 ]; do
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  sleep 1
  i=$((i + 1))
done

if kill -0 "$PID" 2>/dev/null; then
  kill -9 "$PID" 2>/dev/null || true
  sleep 1
fi

chmod +x "$SRC" 2>>"$LOG"

# 2. Reemplazar ejecutable / AppImage de forma atómica
mkdir -p "$(dirname "$DEST")" 2>/dev/null || true
if mv -f "$SRC" "$DEST" 2>>"$LOG"; then
  echo "[$(date)] Reemplazo atómico exitoso en $DEST" >> "$LOG"
elif cp -f "$SRC" "$DEST" 2>>"$LOG"; then
  rm -f "$SRC" 2>/dev/null || true
  echo "[$(date)] Copia exitosa en $DEST" >> "$LOG"
else
  FALLBACK="$HOME/Downloads/Multistream.Chat.AppImage"
  cp -f "$SRC" "$FALLBACK" 2>>"$LOG" && DEST="$FALLBACK"
  rm -f "$SRC" 2>/dev/null || true
fi

chmod +x "$DEST" 2>>"$LOG"
echo "[$(date)] Reiniciando aplicación: $DEST" >> "$LOG"
nohup "$DEST" >/dev/null 2>&1 &

sleep 2
rm -f "$0" 2>/dev/null || true
`;

    fs.writeFileSync(shPath, shContent, { encoding: 'utf8', mode: 0o755 });

    const child = spawn('/bin/sh', [shPath], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        MULTICHAT_SRC: downloadedFilePath,
        MULTICHAT_DEST: targetFilePath,
        MULTICHAT_PID: String(currentPid),
        MULTICHAT_LOG: logPath
      }
    });
    child.unref();
    return true;
  }

  // Windows (win32) self-replacing batch script using Unicode environment variables
  const batPath = path.join(os.tmpdir(), `multichat_updater_${Date.now()}.bat`);
  const logPath = path.join(os.tmpdir(), 'multichat_updater.log');
  const targetExeName = path.basename(targetFilePath);

  const batContent = `@echo off
set "SRC=%MULTICHAT_SRC%"
set "DEST=%MULTICHAT_DEST%"
set "TARGET_NAME=%MULTICHAT_TARGET_NAME%"
set "PID=%MULTICHAT_PID%"
set "LOG=%MULTICHAT_LOG%"

echo [%DATE% %TIME%] === Iniciando actualizador Multichat === > "%LOG%"
echo [%DATE% %TIME%] PID: %PID% >> "%LOG%"
echo [%DATE% %TIME%] Origen: "%SRC%" >> "%LOG%"
echo [%DATE% %TIME%] Destino: "%DEST%" >> "%LOG%"

:: 1. Dar 2 segundos para que Electron cierre limpiamente y el wrapper portable libere el .exe
timeout /t 2 /nobreak >nul
if not "%PID%"=="" taskkill /f /pid %PID% >nul 2>&1

:: 2. Bucle de reemplazo verificado (hasta 25 intentos)
set /a ATTEMPTS=0
:try_replace
set /a ATTEMPTS+=1
echo [%DATE% %TIME%] Intento de reemplazo #%ATTEMPTS% >> "%LOG%"

:: A partir del intento 4, forzar cierre del wrapper portable si sigue reteniendo el archivo
if %ATTEMPTS% geq 4 (
  if not "%TARGET_NAME%"=="" taskkill /f /im "%TARGET_NAME%" >nul 2>&1
  taskkill /f /im "Multistream.Chat.exe" >nul 2>&1
  taskkill /f /im "Multistream Chat.exe" >nul 2>&1
  taskkill /f /im "Multichat Overlay.exe" >nul 2>&1
)

if exist "%DEST%" (
  if exist "%DEST%.old" del /f /q "%DEST%.old" >nul 2>&1
  move /y "%DEST%" "%DEST%.old" >nul 2>&1
)

:: Si DEST sigue existiendo tras move, el archivo sigue bloqueado por Windows
if exist "%DEST%" (
  echo [%DATE% %TIME%] El archivo destino sigue en uso, esperando... >> "%LOG%"
  goto retry_wait
)

copy /y "%SRC%" "%DEST%" >nul 2>&1
if not errorlevel 1 if exist "%DEST%" (
  echo [%DATE% %TIME%] Archivo actualizado exitosamente en "%DEST%" >> "%LOG%"
  goto launch_app
)

:: Restaurar respaldo temporalmente si la copia fallo
if not exist "%DEST%" if exist "%DEST%.old" move /y "%DEST%.old" "%DEST%" >nul 2>&1

:retry_wait
if %ATTEMPTS% geq 25 goto fallback_launch
timeout /t 1 /nobreak >nul
goto try_replace

:fallback_launch
echo [%DATE% %TIME%] Reemplazo en ruta original bloqueado. Copiando en Escritorio... >> "%LOG%"
set "FALLBACK=%USERPROFILE%\\Desktop\\Multistream.Chat.exe"
copy /y "%SRC%" "%FALLBACK%" >nul 2>&1
if not errorlevel 1 if exist "%FALLBACK%" (
  set "DEST=%FALLBACK%"
) else (
  set "DEST=%SRC%"
)

:launch_app
if exist "%DEST%.old" del /f /q "%DEST%.old" >nul 2>&1
if not "%DEST%"=="%SRC%" if exist "%SRC%" del /f /q "%SRC%" >nul 2>&1
echo [%DATE% %TIME%] Iniciando nueva version: "%DEST%" >> "%LOG%"
start "" "%DEST%"

:cleanup
timeout /t 2 /nobreak >nul
(goto) 2>nul & del "%~f0"
`;

  fs.writeFileSync(batPath, batContent, 'utf8');

  const child = spawn('cmd.exe', ['/c', batPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      MULTICHAT_SRC: downloadedFilePath,
      MULTICHAT_DEST: targetFilePath,
      MULTICHAT_TARGET_NAME: targetExeName,
      MULTICHAT_PID: String(currentPid),
      MULTICHAT_LOG: logPath
    }
  });
  child.unref();

  return true;
}

module.exports = {
  CURRENT_VERSION,
  GITHUB_REPO,
  checkForUpdates,
  downloadFile,
  applyInPlaceUpdate,
  getTargetExecutablePath,
  isNewerVersion,
  isUpdateInProgress,
  setUpdateInProgress
};
