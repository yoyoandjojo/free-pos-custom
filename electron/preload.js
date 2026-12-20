/* 预加载脚本：向页面暴露受限的桌面能力 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  info: invoke('app:info'),
  listPrinters: invoke('print:list'),
  printReceipt: invoke('print:receipt'),
  printRaw: invoke('print:raw'),
  ping: invoke('net:ping'),
  resetApp: invoke('app:reset'),
  syncInfo: invoke('sync:info'),
  qrCode: (text, size) => ipcRenderer.invoke('qr:png', text, size)
});
