const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: 400, height: 300 })
  win.loadURL('data:text/html,<meta charset="utf-8"><title>art</title>')
})
app.on('window-all-closed', () => app.quit())
