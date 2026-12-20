/* 免费收银系统自配版 · 种子数据（重餐业态演示数据）—— 浏览器挂 window.SEED，Node 独立服务可直接 require */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.SEED = factory(); })(typeof window !== 'undefined' ? window : this, function () {
  const cats = [
    { id: 'c1', name: '招牌热菜', icon: '🍲' },
    { id: 'c2', name: '凉菜', icon: '🥗' },
    { id: 'c3', name: '海鲜河鲜', icon: '🦐' },
    { id: 'c4', name: '主食点心', icon: '🍚' },
    { id: 'c5', name: '酒水饮料', icon: '🍶' },
    { id: 'c6', name: '套餐宴席', icon: '🎁' }
  ];

  const dishes = [
    { id: 'd1001', cat: 'c1', name: '宫保鸡丁', py: 'gbjd', price: 48, dept: '热菜', icon: '🍗', color: '#f5b455', stock: 999, specs: [{ name: '份量', opts: ['例份', '中份+18', '大份+36'] }], methods: ['微辣', '中辣', '特辣', '免辣'], taboos: ['免葱', '免蒜', '免香菜'], desc: '花生酥脆，荔枝口' },
    { id: 'd1002', cat: 'c1', name: '水煮鱼片', py: 'spyp', price: 68, dept: '热菜', icon: '🐟', color: '#ff6b6b', stock: 999, specs: [{ name: '份量', opts: ['例份', '大份+25'] }], methods: ['微辣', '中辣', '特辣'], taboos: ['免花椒', '免香菜'], desc: '黑鱼现杀' },
    { id: 'd1003', cat: 'c1', name: '红烧肉', py: 'hsr', price: 58, dept: '热菜', icon: '🥩', color: '#e07b39', stock: 999, specs: [{ name: '份量', opts: ['例份', '大份+20'] }], methods: ['常规', '偏甜', '偏咸'], taboos: [], desc: '肥而不腻' },
    { id: 'd1004', cat: 'c1', name: '松鼠桂鱼', py: 'ssgy', price: 128, dept: '热菜', icon: '🐠', color: '#f5b455', stock: 12, specs: [{ name: '规格', opts: ['约1.2斤', '约1.8斤+60'] }], methods: ['糖醋', '豉汁'], taboos: [], desc: '整条现杀' },
    { id: 'd1005', cat: 'c1', name: '干锅花菜', py: 'gghc', price: 32, dept: '热菜', icon: '🥦', color: '#5fd8c0', stock: 999, specs: [{ name: '份量', opts: ['例份'] }], methods: ['微辣', '免辣'], taboos: ['免蒜'], desc: '有机花菜' },
    { id: 'd1006', cat: 'c1', name: '铁板牛柳', py: 'tbnl', price: 78, dept: '热菜', icon: '🥩', color: '#b48cff', stock: 999, specs: [{ name: '熟度', opts: ['七分', '全熟'] }], methods: ['黑椒', '蒜香'], taboos: ['免洋葱'], desc: '现煎铁板' },
    { id: 'd2001', cat: 'c2', name: '夫妻肺片', py: 'fqfp', price: 38, dept: '凉菜', icon: '🥩', color: '#ff6b6b', stock: 999, specs: [{ name: '份量', opts: ['例份'] }], methods: ['微辣', '中辣'], taboos: ['免香菜', '免花生'], desc: '麻辣鲜香' },
    { id: 'd2002', cat: 'c2', name: '拍黄瓜', py: 'pgh', price: 18, dept: '凉菜', icon: '🥒', color: '#5fd8c0', stock: 999, specs: [{ name: '份量', opts: ['例份'] }], methods: ['微辣', '免辣'], taboos: ['免蒜'], desc: '清爽解腻' },
    { id: 'd2003', cat: 'c2', name: '口水鸡', py: 'ksj', price: 42, dept: '凉菜', icon: '🍗', color: '#f5b455', stock: 999, specs: [{ name: '份量', opts: ['半只', '整只+30'] }], methods: ['微辣', '中辣', '特辣'], taboos: ['免花生', '免香菜'], desc: '川式冷吃' },
    { id: 'd2004', cat: 'c2', name: '皮蛋豆腐', py: 'pdfd', price: 22, dept: '凉菜', icon: '🥚', color: '#e8eef9', stock: 999, specs: [{ name: '份量', opts: ['例份'] }], methods: ['常规'], taboos: ['免葱'], desc: '内皮蛋' },
    { id: 'd3001', cat: 'c3', name: '蒜蓉粉丝蒸扇贝', py: 'srfszsb', price: 12, dept: '海鲜', icon: '🐚', color: '#4d8dff', stock: 48, unit: '只', specs: [{ name: '数量', opts: ['1只', '6只', '12只'] }], methods: ['蒜蓉', '豉汁'], taboos: [], desc: '按只售卖' },
    { id: 'd3002', cat: 'c3', name: '清蒸鲈鱼', py: 'qzly', price: 88, dept: '海鲜', icon: '🐟', color: '#5fd8c0', stock: 8, specs: [{ name: '规格', opts: ['约1斤', '约1.5斤+40'] }], methods: ['清蒸', '豉油'], taboos: ['免姜丝'], desc: '活鱼现杀' },
    { id: 'd3003', cat: 'c3', name: '椒盐皮皮虾', py: 'jyppx', price: 98, dept: '海鲜', icon: '🦐', color: '#ff9f43', stock: 6, unit: '份', specs: [{ name: '规格', opts: ['约1斤', '约2斤+90'] }], methods: ['椒盐', '白灼'], taboos: [], desc: '时价，称重为准' },
    { id: 'd3004', cat: 'c3', name: '白灼基围虾', py: 'bzjwx', price: 78, dept: '海鲜', icon: '🦐', color: '#ff6b6b', stock: 10, specs: [{ name: '规格', opts: ['约1斤'] }], methods: ['白灼', '蒜蓉'], taboos: [], desc: '蘸料随餐' },
    { id: 'd4001', cat: 'c4', name: '扬州炒饭', py: 'yzcf', price: 28, dept: '主食', icon: '🍚', color: '#f5b455', stock: 999, specs: [{ name: '份量', opts: ['例份', '大份+10'] }], methods: ['常规'], taboos: ['免葱', '免蛋'], desc: '' },
    { id: 'd4002', cat: 'c4', name: '手工水饺', py: 'sgsj', price: 26, dept: '主食', icon: '🥟', color: '#e8eef9', stock: 60, specs: [{ name: '馅料', opts: ['猪肉白菜', '韭菜鸡蛋', '三鲜'] }], methods: ['水煮', '蒸制'], taboos: [], desc: '现包' },
    { id: 'd4003', cat: 'c4', name: '银丝卷', py: 'ysj', price: 16, dept: '点心', icon: '🥖', color: '#f5b455', stock: 40, specs: [{ name: '份量', opts: ['例份(6个)'] }], methods: ['常规'], taboos: [], desc: '' },
    { id: 'd4004', cat: 'c4', name: '红糖糍粑', py: 'htcb', price: 22, dept: '点心', icon: '🍡', color: '#e07b39', stock: 30, specs: [{ name: '份量', opts: ['例份(8块)'] }], methods: ['常规'], taboos: [], desc: '' },
    { id: 'd5001', cat: 'c5', name: '雪花啤酒', py: 'xhpj', price: 12, dept: '酒水', icon: '🍺', color: '#4d8dff', stock: 120, unit: '瓶', specs: [{ name: '规格', opts: ['500ml瓶', '500ml×6' ] }], methods: ['冰镇', '常温'], taboos: [], desc: '' },
    { id: 'd5002', cat: 'c5', name: '鲜榨橙汁', py: 'xzcz', price: 22, dept: '酒水', icon: '🥤', color: '#ff9f43', stock: 30, specs: [{ name: '规格', opts: ['扎', '杯'] }], methods: ['去冰', '正常冰'], taboos: [], desc: '' },
    { id: 'd5003', cat: 'c5', name: '可乐', py: 'kl', price: 8, dept: '酒水', icon: '🥤', color: '#e07b39', stock: 100, unit: '罐', specs: [{ name: '规格', opts: ['罐'] }], methods: ['冰镇', '常温'], taboos: [], desc: '' },
    { id: 'd5004', cat: 'c5', name: '长城干红', py: 'ccgh', price: 168, dept: '酒水', icon: '🍷', color: '#b48cff', stock: 15, unit: '瓶', specs: [{ name: '规格', opts: ['750ml'] }], methods: ['常规'], taboos: [], desc: '带开瓶器' },
    { id: 'd6001', cat: 'c6', name: '双人套餐', py: 'srtc', price: 168, dept: '套餐', icon: '💑', color: '#ff6b6b', stock: 999, specs: [{ name: '套餐', opts: ['标准', '升级+58'] }], methods: [], taboos: [], desc: '含4菜1汤2主食', combo: ['d1001', 'd2002', 'd4001', 'd5003'] },
    { id: 'd6002', cat: 'c6', name: '家宴8人餐', py: 'jy8rc', price: 888, dept: '套餐', icon: '🎁', color: '#f5b455', stock: 999, specs: [{ name: '套餐', opts: ['标准', '豪华+300'] }], methods: [], taboos: [], desc: '含10菜2汤4主食果盘', combo: ['d1001', 'd1002', 'd1004', 'd2001', 'd3001', 'd4001', 'd4002'] },
    { id: 'd6003', cat: 'c6', name: '宝宝满月宴(10人)', py: 'bbmyy', price: 1288, dept: '套餐', icon: '🍼', color: '#b48cff', stock: 999, specs: [{ name: '套餐', opts: ['标准'] }], methods: [], taboos: [], desc: '含12菜2汤6主食', combo: ['d1003', 'd1004', 'd3002', 'd4001', 'd5002'] }
  ];

  const areas = [
    { id: 'a1', name: '大厅' },
    { id: 'a2', name: '包间' },
    { id: 'a3', name: '露台' }
  ];

  const tables = [
    { id: 't01', area: 'a1', name: 'A01', seats: 2, status: 'idle', orderId: null },
    { id: 't02', area: 'a1', name: 'A02', seats: 2, status: 'idle', orderId: null },
    { id: 't03', area: 'a1', name: 'A03', seats: 4, status: 'dining', orderId: 'o_demo1' },
    { id: 't04', area: 'a1', name: 'A04', seats: 4, status: 'idle', orderId: null },
    { id: 't05', area: 'a1', name: 'A05', seats: 4, status: 'reserved', orderId: null },
    { id: 't06', area: 'a1', name: 'A06', seats: 6, status: 'idle', orderId: null },
    { id: 't07', area: 'a1', name: 'A07', seats: 6, status: 'dining', orderId: 'o_demo2' },
    { id: 't08', area: 'a1', name: 'A08', seats: 6, status: 'clearing', orderId: null },
    { id: 't09', area: 'a1', name: 'A09', seats: 8, status: 'idle', orderId: null },
    { id: 'b01', area: 'a2', name: '包间·梅', seats: 10, status: 'idle', orderId: null },
    { id: 'b02', area: 'a2', name: '包间·兰', seats: 12, status: 'dining', orderId: 'o_demo3' },
    { id: 'b03', area: 'a2', name: '包间·竹', seats: 12, status: 'idle', orderId: null },
    { id: 'b04', area: 'a2', name: '包间·菊', seats: 16, status: 'reserved', orderId: null },
    { id: 'l01', area: 'a3', name: 'L01', seats: 4, status: 'idle', orderId: null },
    { id: 'l02', area: 'a3', name: 'L02', seats: 4, status: 'idle', orderId: null }
  ];

  const staff = [
    { id: 's1', name: '王店长', pin: '1234', role: 'manager', phone: '13800000001' },
    { id: 's2', name: '小李', pin: '0000', role: 'cashier', phone: '13800000002' },
    { id: 's3', name: '张姐', pin: '1111', role: 'waiter', phone: '13800000003' }
  ];

  const promotions = [
    { id: 'p1', name: '全场9折', type: 'discount', value: 0.9, scope: 'all', enabled: true, note: '周一至周五' },
    { id: 'p2', name: '满300减30', type: 'reduce', value: 30, threshold: 300, scope: 'all', enabled: true, note: '' },
    { id: 'p3', name: '宝宝宴赠果盘', type: 'gift', value: 0, scope: 'cat:c6', enabled: false, note: '' }
  ];

  const settings = {
    storeName: '龙腾轩·示范店',
    brand: '免费收银系统自配版',
    address: '示范市示范路 88 号',
    phone: '400-800-1234',
    receiptFooter: '谢谢惠顾，欢迎再次光临',
    currency: '¥',
    offlineMode: false,
    syncServer: 'http://192.168.1.10:8080',
    payChannel: {
      mode: 'aggregate',
      provider: '聚合支付',
      merchantNo: '880012345678',
      terminalId: 'T0001',
      appKey: 'sk_****************abcd',
      backupProvider: '备用通道',
      backupMerchantNo: '880087654321'
    },
    printers: {
      receipt: { name: '前厅小票机', type: '热敏80mm', ip: '192.168.1.201', deviceName: '', enabled: true },
      kitchen: [
        { dept: '热菜', name: '热菜间打印机', ip: '192.168.1.202', enabled: true, copies: 2 },
        { dept: '凉菜', name: '凉菜间打印机', ip: '192.168.1.203', enabled: true, copies: 1 },
        { dept: '海鲜', name: '海鲜池打印机', ip: '192.168.1.204', enabled: true, copies: 1 },
        { dept: '主食', name: '主食间打印机', ip: '192.168.1.205', enabled: false, copies: 1 },
        { dept: '点心', name: '点心间打印机', ip: '192.168.1.206', enabled: false, copies: 1 },
        { dept: '酒水', name: '吧台打印机', ip: '192.168.1.207', enabled: true, copies: 1 }
      ]
    },
    scanner: { type: '键盘仿真扫码枪', port: 'USB-HID', enabled: true },
    wizardDone: false,
    configVersion: 3,
    configHistory: [
      { v: 1, time: '2026-12-10 09:12', note: '初始化配置' },
      { v: 2, time: '2026-12-14 15:40', note: '接入聚合支付主通道' },
      { v: 3, time: '2026-12-17 11:05', note: '新增包间打印机' }
    ]
  };

  const demoOrders = [
    {
      id: 'o_demo1', tableId: 't03', no: 'A03-001', status: 'dining', openTime: '2026-12-18 11:20', guests: 3,
      items: [
        { uid: 'i1', dishId: 'd1001', name: '宫保鸡丁', qty: 1, spec: '例份', method: '中辣', taboo: '免香菜', price: 48, returned: 0 },
        { uid: 'i2', dishId: 'd2002', name: '拍黄瓜', qty: 1, spec: '例份', method: '微辣', taboo: '', price: 18, returned: 0 },
        { uid: 'i3', dishId: 'd5003', name: '可乐', qty: 2, spec: '罐', method: '冰镇', taboo: '', price: 8, returned: 0 }
      ],
      discount: 0, payments: [], syncState: 'synced', kotPrinted: true
    },
    {
      id: 'o_demo2', tableId: 't07', no: 'A07-002', status: 'dining', openTime: '2026-12-18 11:45', guests: 5,
      items: [
        { uid: 'i4', dishId: 'd1002', name: '水煮鱼片', qty: 1, spec: '大份+25', method: '中辣', taboo: '免香菜', price: 93, returned: 0 },
        { uid: 'i5', dishId: 'd3001', name: '蒜蓉粉丝蒸扇贝', qty: 6, spec: '1只', method: '蒜蓉', taboo: '', price: 12, returned: 0 },
        { uid: 'i6', dishId: 'd1005', name: '干锅花菜', qty: 1, spec: '例份', method: '微辣', taboo: '', price: 32, returned: 0 }
      ],
      discount: 0, payments: [], syncState: 'synced', kotPrinted: true
    },
    {
      id: 'o_demo3', tableId: 'b02', no: 'B02-003', status: 'dining', openTime: '2026-12-18 12:05', guests: 10,
      items: [
        { uid: 'i7', dishId: 'd6002', name: '家宴8人餐', qty: 1, spec: '标准', method: '', taboo: '', price: 888, returned: 0 },
        { uid: 'i8', dishId: 'd5004', name: '长城干红', qty: 2, spec: '750ml', method: '', taboo: '', price: 168, returned: 0 }
      ],
      discount: 50, payments: [], syncState: 'synced', kotPrinted: true
    }
  ];

  const _d = new Date(), _p = n => String(n).padStart(2, '0');
  const today = _d.getFullYear() + '-' + _p(_d.getMonth() + 1) + '-' + _p(_d.getDate());
  const tomorrow = (function () { const x = new Date(Date.now() + 864e5); return x.getFullYear() + '-' + _p(x.getMonth() + 1) + '-' + _p(x.getDate()); })();
  const reservations = [
    { id: 'r1', tableId: 't05', tableName: 'A05', date: today, start: '18:00', end: '20:00', name: '陈先生', phone: '13900000001', guests: 4, note: '靠窗，宝宝椅', status: 'booked', createdAt: today + ' 10:00', createdBy: '王店长' },
    { id: 'r2', tableId: 'b04', tableName: '包间·菊', date: today, start: '18:30', end: '21:00', name: '刘女士', phone: '13900000002', guests: 14, note: '生日宴，需布置', status: 'booked', createdAt: today + ' 10:05', createdBy: '王店长' },
    { id: 'r3', tableId: 'b02', tableName: '包间·兰', date: tomorrow, start: '11:30', end: '13:30', name: '赵总', phone: '13900000003', guests: 10, note: '商务宴请，需要投影', status: 'booked', createdAt: today + ' 11:00', createdBy: '王店长' }
  ];

  const shifts = [
    { id: 'sh0', cashier: '王店长', start: '2026-12-18 09:00', end: '2026-12-18 11:00', opening: 500, expected: 980, counted: 980, diff: 0, orders: 6, turnover: 1480 }
  ];

  const audit = [
    { time: '2026-12-18 09:00', user: '王店长', action: '开店/开班', detail: '备用金 ¥500' },
    { time: '2026-12-18 09:12', user: '王店长', action: '配置变更', detail: '聚合支付终端号 T0001' },
    { time: '2026-12-18 11:20', user: '小李', action: '开台', detail: 'A03 3位' }
  ];

  return { cats, dishes, areas, tables, staff, promotions, settings, orders: demoOrders, reservations, shifts, audit };
});
