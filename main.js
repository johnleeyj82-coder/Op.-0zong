// Op. 0zong — desktop shell (made by 0zong)
// Lives in the system tray. Listens to keystrokes system-wide (only "a key went
// down", never which key) and forwards a tick to the window, which turns typing
// into music. Closing the window keeps it running, like an auto-clicker utility.
const {
  app, BrowserWindow, ipcMain, dialog, globalShortcut, shell, systemPreferences,
  Tray, Menu, nativeImage, protocol, net, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

let uIOhook = null;
try { ({ uIOhook } = require('uiohook-napi')); } catch (err) { console.error('uiohook-napi failed to load', err); }

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('app.op0zong');
if (!app.requestSingleInstanceLock()) { app.quit(); }

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const RENDERER = path.join(__dirname, 'renderer');
const FULL = { width: 480, height: 440 };
const MINI = { width: 340, height: 96 };
const startHidden = process.argv.includes('--hidden');

let win = null;
let tray = null;
let quitting = false;
let trayHintShown = false;
const status = { on: false, title: '' };

const libDir = () => {
  const dir = path.join(app.getPath('userData'), 'library');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    ...FULL,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    title: 'Op. 0zong',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // keep the music engine running while you type in other apps
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.loadURL('app://local/index.html');
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (!quitting) { e.preventDefault(); hideToTray(); }
  });
  win.on('closed', () => { win = null; });
}

function showWindow() {
  if (!win) return;
  win.show();
  win.focus();
}

function hideToTray() {
  if (!win) return;
  win.hide();
  if (!trayHintShown && tray && process.platform === 'win32') {
    trayHintShown = true;
    tray.displayBalloon({
      iconType: 'info',
      title: 'Op. 0zong',
      content: '트레이에서 계속 연주 중이에요. 아이콘을 누르면 다시 열려요.',
    });
  }
}

function setMini(mini) {
  if (!win) return;
  const size = mini ? MINI : FULL;
  const [x, y] = win.getPosition();
  const [w] = win.getSize();
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  const nx = clamp(x + w - size.width, area.x, area.x + area.width - size.width); // keep the right edge in place
  win.setResizable(true);
  win.setBounds({ x: nx, y: clamp(y, area.y, area.y + area.height - size.height), ...size });
  win.setResizable(false);
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ---------- tray ---------- */
function trayIcon() {
  const file = path.join(__dirname, 'build', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png');
  const img = nativeImage.createFromPath(file);
  return img.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 }) : img;
}

function send(cmd) { if (win) win.webContents.send('command', cmd); }

function loginPath() { return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath; }
function autoStartEnabled() {
  try { return app.getLoginItemSettings({ path: loginPath(), args: ['--hidden'] }).openAtLogin; } catch { return false; }
}

function refreshTray() {
  if (!tray) return;
  tray.setToolTip(`Op. 0zong — ${status.on ? '켜짐' : '꺼짐'}${status.title ? ' · ' + status.title : ''}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status.title ? `♪ ${status.title}` : 'Op. 0zong', enabled: false },
    { type: 'separator' },
    { label: '연주 켜기', type: 'checkbox', checked: status.on, accelerator: 'CommandOrControl+Alt+S', click: (item) => send(item.checked ? 'on' : 'off') },
    { label: '다음 곡', click: () => send('next') },
    { type: 'separator' },
    { label: '창 열기', click: () => { send('full'); showWindow(); } },
    { label: '작은 팝업으로 보기', click: () => { send('mini'); showWindow(); } },
    { label: '트레이로 숨기기', click: () => hideToTray() },
    { type: 'separator' },
    {
      label: '컴퓨터 켤 때 자동 실행', type: 'checkbox', checked: autoStartEnabled(),
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, path: loginPath(), args: ['--hidden'], openAsHidden: true });
        refreshTray();
      },
    },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]));
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.on('click', () => {
    if (!win) return;
    if (win.isVisible() && win.isFocused()) hideToTray(); else showWindow();
  });
  refreshTray();
}

/* ---------- global keyboard hook ---------- */
// modifier keys and IME toggles alone don't count as typing
const IGNORED = new Set([29, 3613, 42, 54, 56, 3640, 3675, 3676, 58, 112, 114, 3638, 3639]);
const held = new Set();

function startHook() {
  if (!uIOhook) { notify('키보드 감지를 시작하지 못했어요. 앱을 다시 설치해 보세요.'); return; }
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    systemPreferences.isTrustedAccessibilityClient(true);
    notify('시스템 설정 → 개인정보 보호 → 손쉬운 사용에서 Op. 0zong을 허용한 뒤 앱을 다시 여세요.');
  }
  uIOhook.on('keydown', (e) => {
    if (IGNORED.has(e.keycode) || held.has(e.keycode)) return; // ignore auto-repeat while held
    held.add(e.keycode);
    if (win && !win.isDestroyed()) win.webContents.send('key');
  });
  uIOhook.on('keyup', (e) => held.delete(e.keycode));
  try { uIOhook.start(); } catch (err) { console.error(err); notify('키보드 감지를 시작하지 못했어요.'); }
}

function notify(msg) {
  if (!win) return;
  const go = () => win && win.webContents.send('notice', msg);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(go, 800));
  else go();
}

/* ---------- song library (user MIDI files) ---------- */
function listSongs() {
  const dir = libDir();
  return fs.readdirSync(dir)
    .filter((f) => /\.(mid|midi)$/i.test(f))
    .sort()
    .map((f) => ({ id: f, name: f.replace(/^\d+-/, ''), data: fs.readFileSync(path.join(dir, f)) }));
}

ipcMain.handle('songs:list', () => listSongs());
ipcMain.handle('songs:add', (_e, files) => {
  const dir = libDir();
  for (const f of files || []) {
    const safe = path.basename(String(f.name)).replace(/[^\w.\- ()가-힣]/g, '_').slice(0, 120) || 'song.mid';
    const name = /\.(mid|midi)$/i.test(safe) ? safe : safe + '.mid';
    fs.writeFileSync(path.join(dir, `${Date.now()}-${name}`), Buffer.from(f.data));
  }
  return listSongs();
});
ipcMain.handle('songs:pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'MIDI 파일 추가',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'MIDI', extensions: ['mid', 'midi'] }],
  });
  if (res.canceled) return [];
  return res.filePaths.map((p) => ({ name: path.basename(p), data: fs.readFileSync(p) }));
});
ipcMain.handle('songs:remove', (_e, id) => {
  const p = path.join(libDir(), path.basename(String(id)));
  if (fs.existsSync(p)) fs.unlinkSync(p);
  return listSongs();
});
ipcMain.handle('open-external', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle('pin', (_e, on) => { if (win) win.setAlwaysOnTop(!!on, 'floating'); });
ipcMain.handle('mini', (_e, on) => setMini(!!on));
ipcMain.on('state', (_e, s) => { Object.assign(status, s || {}); refreshTray(); });
ipcMain.on('win', (_e, action) => {
  if (action === 'hide') hideToTray();
  if (action === 'quit') { quitting = true; app.quit(); }
});

/* ---------- lifecycle ---------- */
app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(RENDERER, decodeURIComponent(pathname)));
    if (!file.startsWith(RENDERER)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
  createTray();
  startHook();
  globalShortcut.register('CommandOrControl+Alt+S', () => win && win.webContents.send('toggle'));
});

app.on('second-instance', () => showWindow());
app.on('activate', () => showWindow());
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { /* stay in the tray */ });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  try { uIOhook && uIOhook.stop(); } catch { /* already stopped */ }
});
