// preload.cjs: what the desktop app lends the studio's page. On a Mac, the page's menus become the app's menu bar
// (#134, #162): the page describes them, main.cjs draws them, and the id of the item chosen comes back. And the system's own
// folder picker, so a project can be linked by choosing it: the path chosen comes back, and nothing else crosses. And
// the appearance chosen, so the app's own menus and dialogs are light or dark as the page is.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studioNative', {
  platform: process.platform,
  setMenus: menus => ipcRenderer.send('studio:menus', menus),
  pickFolder: () => ipcRenderer.invoke('studio:pick-folder'),
  pickFile: () => ipcRenderer.invoke('studio:pick-file'),
  // The appearance chosen in Settings, for the app's own menus and dialogs: 'system', 'light' or 'dark'.
  setTheme: theme => ipcRenderer.send('studio:theme', theme),
  // Off a Mac, where the page draws the menu bar (#162): its app menu's Open Log File and Quit.
  showLog: () => ipcRenderer.send('studio:show-log'),
  quit: () => ipcRenderer.send('studio:quit'),
  // The drivine command (#94): null where the app carries none, else where it is installed; each action answers the same.
  cli: () => ipcRenderer.invoke('studio:cli'),
  installCli: () => ipcRenderer.invoke('studio:cli-install'),
  uninstallCli: () => ipcRenderer.invoke('studio:cli-uninstall'),
  // SQLite files handed to the app (#236): taken once each, as paths; and told when one is waiting, to take it.
  takeFiles: () => ipcRenderer.invoke('studio:take-files'),
  onFilesWaiting: handler => {
    const listener = () => handler();
    ipcRenderer.on('studio:files-waiting', listener);
    return () => ipcRenderer.removeListener('studio:files-waiting', listener);
  },
  onMenu: handler => {
    const listener = (_event, id) => handler(id);
    ipcRenderer.on('studio:menu', listener);
    return () => ipcRenderer.removeListener('studio:menu', listener);
  },
});
