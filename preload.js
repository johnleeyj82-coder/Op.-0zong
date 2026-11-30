const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sonata', {
  onKey: (cb) => ipcRenderer.on('key', () => cb()),
  onToggle: (cb) => ipcRenderer.on('toggle', () => cb()),
  onCommand: (cb) => ipcRenderer.on('command', (_e, cmd) => cb(cmd)),
  onNotice: (cb) => ipcRenderer.on('notice', (_e, msg) => cb(msg)),
  listSongs: () => ipcRenderer.invoke('songs:list'),
  addSongs: (files) => ipcRenderer.invoke('songs:add', files),
  pickSongs: () => ipcRenderer.invoke('songs:pick'),
  removeSong: (id) => ipcRenderer.invoke('songs:remove', id),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  setPin: (on) => ipcRenderer.invoke('pin', on),
  setMini: (on) => ipcRenderer.invoke('mini', on),
  reportState: (s) => ipcRenderer.send('state', s),
  win: (action) => ipcRenderer.send('win', action),
});
