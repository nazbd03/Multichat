const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { startServer, appEvents } = require('./src/server');
const { checkForUpdates, getTargetExecutablePath, CURRENT_VERSION } = require('./src/updater');

const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const isSmokeTest = process.env.MULTICHAT_SMOKE_TEST === '1';

// Prevent black window and SUID sandbox crashes on CachyOS, Arch, Ubuntu 24.04+, Wayland (KDE/Hyprland) + NVIDIA/Mesa
if (isLinux) {
  if (process.env.MULTICHAT_ENABLE_GPU !== '1') {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
  }
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-setuid-sandbox');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage');

  if (!process.argv.some(a => a.startsWith('--ozone-platform'))) {
    if (process.env.DISPLAY) {
      app.commandLine.appendSwitch('ozone-platform', 'x11');
    } else if (process.env.WAYLAND_DISPLAY) {
      app.commandLine.appendSwitch('ozone-platform', 'wayland');
    }
  }
}

// Prevent background timer throttling so OBS WebSocket and alerts are always instant
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

// Prevent multiple instances of the app
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let serverInstance = null;
const PORT = 3333;
const isHiddenLaunch = process.argv.includes('--hidden') || process.argv.includes('--background') || process.argv.includes('-h');

function getLinuxAutostartFilePath() {
  const autostartDir = path.join(os.homedir(), '.config', 'autostart');
  return path.join(autostartDir, 'multichat-overlay.desktop');
}

function getAutoStartEnabled() {
  if (isLinux) {
    return fs.existsSync(getLinuxAutostartFilePath());
  }
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch (_) {
    return false;
  }
}

function setAutoStartEnabled(enabled) {
  if (isLinux) {
    const desktopFile = getLinuxAutostartFilePath();
    if (enabled) {
      const dir = path.dirname(desktopFile);
      fs.mkdirSync(dir, { recursive: true });
      const execTarget = process.env.APPIMAGE || getTargetExecutablePath() || app.getPath('exe');
      const content = `[Desktop Entry]
Type=Application
Version=1.0
Name=Multistream Chat Overlay
Comment=Multistream Chat Overlay en segundo plano para OBS Studio
Exec="${execTarget}" --hidden
Terminal=false
StartupNotify=false
X-GNOME-Autostart-enabled=true
`;
      fs.writeFileSync(desktopFile, content, 'utf8');
    } else if (fs.existsSync(desktopFile)) {
      fs.unlinkSync(desktopFile);
    }
    return;
  }

  app.setLoginItemSettings({
    openAtLogin: Boolean(enabled),
    args: ['--hidden']
  });
}

function showTrayNotification(title, content) {
  const notifTitle = title || 'Multistream Chat Overlay';
  const notifBody = content || 'Activo en segundo plano para OBS Studio';

  if (isWin && tray && typeof tray.displayBalloon === 'function') {
    try {
      tray.displayBalloon({
        title: notifTitle,
        content: notifBody,
        iconType: 'info'
      });
      return;
    } catch (_) {}
  }

  try {
    if (Notification && Notification.isSupported()) {
      const pngPath = path.join(__dirname, 'public', 'icon.png');
      const n = new Notification({
        title: notifTitle,
        body: notifBody,
        icon: fs.existsSync(pngPath) ? pngPath : undefined
      });
      n.show();
    }
  } catch (_) {}
}

function showAndFocusWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    showAndFocusWindow();
  }
}

async function promptUpdateCheck(isManual = false) {
  try {
    const updateInfo = await checkForUpdates();
    if (updateInfo.error) {
      if (isManual && mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          title: 'Comprobación de Actualizaciones',
          message: 'No se pudo comprobar actualizaciones en GitHub.',
          detail: updateInfo.error,
          buttons: ['Aceptar']
        });
      }
      return;
    }

    if (updateInfo.updateAvailable) {
      if (!isManual && (!mainWindow || !mainWindow.isVisible())) {
        showTrayNotification(
          'Nueva versión disponible',
          `Multichat ${updateInfo.latestVersion} está disponible para actualizar.`
        );
        return;
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        const canAuto = Boolean(updateInfo.canAutoUpdate || updateInfo.hasExeAsset);
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: '🚀 Nueva Versión Disponible',
          message: `¡Hay una nueva versión disponible! (${updateInfo.latestVersion})`,
          detail: `Versión actual: v${updateInfo.currentVersion}\nNueva versión: ${updateInfo.latestVersion}\n\nNovedades:\n${(updateInfo.releaseNotes || '').slice(0, 900)}\n\n${canAuto ? '¿Deseas actualizar ahora? La app descargará la actualización, reemplazará este mismo ejecutable y se reiniciará sola.' : '¿Deseas abrir la descarga oficial en GitHub Releases?'}`,
          buttons: [canAuto ? 'Actualizar y Reiniciar Ahora' : 'Descargar desde GitHub', 'Más tarde'],
          defaultId: 0,
          cancelId: 1
        });

        if (choice.response === 0) {
          if (canAuto) {
            showTrayNotification('Multichat', `Descargando versión ${updateInfo.latestVersion}...`);
            try {
              const res = await fetch(`http://localhost:${PORT}/api/updates/download-and-apply`, {
                method: 'POST'
              });
              const resData = await res.json();
              if (!res.ok && !resData.ok) {
                dialog.showErrorBox('Error al Actualizar', resData.error || 'No se pudo aplicar la actualización.');
              }
            } catch (err) {
              dialog.showErrorBox('Error al Actualizar', 'No se pudo descargar la actualización: ' + err.message);
            }
          } else {
            shell.openExternal(updateInfo.downloadUrl || updateInfo.htmlUrl);
          }
        }
      }
    } else if (isManual) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'Multichat Actualizado',
          message: `Tienes la versión más reciente (v${CURRENT_VERSION}).`,
          detail: updateInfo.message || 'No hay nuevas actualizaciones disponibles en GitHub Releases.',
          buttons: ['Aceptar']
        });
      }
    }
  } catch (err) {
    console.warn('[Updater] Error checking updates:', err.message);
    if (isManual && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Comprobación de Actualizaciones',
        message: 'No se pudo conectar con GitHub Releases.',
        detail: err.message,
        buttons: ['Aceptar']
      });
    }
  }
}

function updateTrayMenu() {
  if (!tray) return;

  const isVisible = mainWindow && mainWindow.isVisible();
  const openAtLogin = getAutoStartEnabled();
  const autoStartLabel = isWin
    ? '🚀 Iniciar con Windows (Segundo Plano)'
    : '🚀 Iniciar con el Sistema (Segundo Plano)';

  const contextMenu = Menu.buildFromTemplate([
    {
      label: isVisible ? '🔽 Ocultar a Segundo Plano' : '💻 Abrir Panel de Control',
      click: () => {
        toggleWindow();
      }
    },
    { type: 'separator' },
    {
      label: '📋 Copiar URL para OBS',
      click: () => {
        clipboard.writeText(`http://localhost:${PORT}/overlay`);
        showTrayNotification('Enlace Copiado', 'http://localhost:3333/overlay copiado al portapapeles.');
      }
    },
    {
      label: '📺 Ver Overlay en Navegador',
      click: () => {
        shell.openExternal(`http://localhost:${PORT}/overlay`);
      }
    },
    { type: 'separator' },
    {
      label: autoStartLabel,
      type: 'checkbox',
      checked: openAtLogin,
      click: (menuItem) => {
        try {
          setAutoStartEnabled(menuItem.checked);
          showTrayNotification(
            'Inicio Automático',
            menuItem.checked ? 'La app se iniciará en segundo plano al iniciar sesión.' : 'Inicio automático desactivado.'
          );
        } catch (e) {
          console.warn('[AutoStart] Error setting login item:', e.message);
        }
      }
    },
    { type: 'separator' },
    {
      label: '📁 Abrir Carpeta de Configuración',
      click: () => {
        try {
          const { getWritableConfigPath } = require('./src/config');
          const cfgPath = getWritableConfigPath();
          shell.showItemInFolder(cfgPath);
        } catch (e) {
          console.warn('[Tray] Error opening config folder:', e.message);
        }
      }
    },
    {
      label: '🔄 Buscar Actualizaciones',
      click: () => {
        showAndFocusWindow();
        promptUpdateCheck(true);
      }
    },
    { type: 'separator' },
    {
      label: '❌ Salir Completamente',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray() {
  try {
    let trayImage;
    const pngPath = path.join(__dirname, 'public', 'icon.png');
    const icoPath = path.join(__dirname, 'public', 'app.ico');

    if (isWin && fs.existsSync(icoPath)) {
      trayImage = nativeImage.createFromPath(icoPath);
    } else if (fs.existsSync(pngPath)) {
      trayImage = nativeImage.createFromPath(pngPath).resize({ width: 22, height: 22 });
    } else {
      trayImage = nativeImage.createEmpty();
    }

    tray = new Tray(trayImage);
    tray.setToolTip('Multistream Chat Overlay (Activo en Segundo Plano)');

    updateTrayMenu();

    tray.on('click', () => {
      toggleWindow();
    });

    tray.on('double-click', () => {
      showAndFocusWindow();
    });
  } catch (err) {
    console.warn('[Tray] Could not create system tray icon:', err.message);
  }
}

async function createWindow() {
  const iconPath = isWin
    ? path.join(__dirname, 'public', 'app.ico')
    : path.join(__dirname, 'public', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 950,
    minHeight: 650,
    title: 'Multistream Chat Overlay - Twitch, Kick, YouTube, TikTok',
    backgroundColor: '#0a0b10',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: !isHiddenLaunch,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  });

  const panelUrl = `http://127.0.0.1:${PORT}`;
  mainWindow.loadURL(panelUrl);

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame) {
      console.warn(`[Electron] Error cargando panel (${errorCode}: ${errorDescription}). Reintentando...`);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadURL(panelUrl);
        }
      }, 700);
    }
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[Electron] Proceso renderer terminado:', details.reason, details.exitCode);
    if (details.reason !== 'clean-exit') {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      }, 700);
    }
  });

  if (isSmokeTest) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const domCheck = await mainWindow.webContents.executeJavaScript(
            `JSON.stringify({ title: document.title, cards: document.querySelectorAll('.platform-card').length, header: Boolean(document.querySelector('.app-header')) })`
          );
          const parsedDom = JSON.parse(domCheck);
          const image = await mainWindow.webContents.capturePage();
          const size = image.getSize();
          const bitmap = image.toBitmap();
          let nonBgPixels = 0;
          // Count pixels that differ noticeably from #0a0b10 (BGRA: ~16, 11, 10)
          for (let i = 0; i < bitmap.length; i += 16) {
            const b = bitmap[i];
            const g = bitmap[i + 1];
            const r = bitmap[i + 2];
            if (Math.abs(r - 10) > 18 || Math.abs(g - 11) > 18 || Math.abs(b - 16) > 18) {
              nonBgPixels++;
            }
          }
          console.log('[SMOKE_TEST]', { ...parsedDom, width: size.width, height: size.height, nonBgPixels });
          if (parsedDom.cards >= 4 && parsedDom.header && nonBgPixels > 500) {
            console.log('SMOKE_TEST_PASSED');
            app.isQuitting = true;
            app.quit();
            process.exit(0);
          } else {
            console.error('SMOKE_TEST_FAILED: Window rendered blank/black or missing DOM!');
            process.exit(1);
          }
        } catch (err) {
          console.error('SMOKE_TEST_ERROR:', err);
          process.exit(1);
        }
      }, 1800);
    });
  }

  // Handle external links (open in user's default browser)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  app.on('second-instance', () => {
    showAndFocusWindow();
  });

  const menuTemplate = [
    {
      label: 'Archivo',
      submenu: [
        {
          label: 'Copiar URL de OBS',
          accelerator: 'CmdOrCtrl+C',
          click: () => {
            clipboard.writeText(`http://localhost:${PORT}/overlay`);
          }
        },
        {
          label: 'Abrir OBS Overlay en Navegador',
          click: () => {
            shell.openExternal(`http://localhost:${PORT}/overlay`);
          }
        },
        { type: 'separator' },
        {
          label: 'Ocultar a Segundo Plano',
          accelerator: 'CmdOrCtrl+M',
          click: () => {
            mainWindow.hide();
          }
        },
        {
          label: 'Salir Completamente',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            app.isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    {
      label: 'Ver',
      submenu: [
        { label: 'Recargar Panel', accelerator: 'CmdOrCtrl+R', click: () => mainWindow.reload() },
        { label: 'Forzar Recarga', accelerator: 'CmdOrCtrl+Shift+R', click: () => mainWindow.webContents.reloadIgnoringCache() },
        { type: 'separator' },
        { label: 'Pantalla Completa', accelerator: 'F11', click: () => mainWindow.setFullScreen(!mainWindow.isFullScreen()) },
        { label: 'Herramientas de Desarrollador', accelerator: 'CmdOrCtrl+Shift+I', click: () => mainWindow.webContents.toggleDevTools() }
      ]
    },
    {
      label: 'Ayuda',
      submenu: [
        {
          label: '🔄 Buscar Actualizaciones en GitHub...',
          click: () => {
            promptUpdateCheck(true);
          }
        },
        { type: 'separator' },
        {
          label: 'Overlay para OBS: http://localhost:3333/overlay',
          click: () => {
            shell.openExternal(`http://localhost:${PORT}/overlay`);
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  if (!tray) {
    createTray();
  }

  mainWindow.on('show', () => updateTrayMenu());
  mainWindow.on('hide', () => updateTrayMenu());

  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      showTrayNotification(
        'Multistream Chat Overlay',
        'La aplicación sigue activa en segundo plano. Tu chat en OBS sigue funcionando.'
      );
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (isHiddenLaunch) {
    showTrayNotification(
      'Multistream Chat Overlay',
      'Iniciado en segundo plano. El overlay para OBS está listo.'
    );
  }
}

app.whenReady().then(async () => {
  try {
    serverInstance = await startServer(PORT);
    console.log('[Electron] Servidor backend listo.');
    await createWindow();

    // If launched hidden in background, check quietly and notify via system tray
    if (isHiddenLaunch) {
      setTimeout(() => {
        promptUpdateCheck(false);
      }, 5000);
    }

    if (appEvents) {
      appEvents.on('hide-window', () => {
        if (mainWindow) {
          mainWindow.hide();
          showTrayNotification(
            'Multistream Chat Overlay',
            'Aplicación en segundo plano. Los directos y OBS siguen conectados.'
          );
        }
      });

      appEvents.on('show-window', () => {
        showAndFocusWindow();
      });

      appEvents.on('open-external', (url) => {
        if (url && /^https?:\/\//i.test(url)) {
          shell.openExternal(url);
        }
      });

      appEvents.on('update-progress', ({ status, percent }) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (status === 'downloading') {
            mainWindow.setProgressBar(Math.max(0.02, Math.min(1, (percent || 0) / 100)));
          } else {
            mainWindow.setProgressBar(-1);
          }
        }
      });

      appEvents.on('quit-app', () => {
        app.isQuitting = true;
        app.quit();
      });
    }
  } catch (err) {
    console.error('[Electron] Error al iniciar:', err);
  }

  app.on('activate', () => {
    showAndFocusWindow();
  });
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

app.on('window-all-closed', () => {
  if (app.isQuitting) {
    app.quit();
  }
});
