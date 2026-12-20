/* 短信网关：mock（模拟网关，只记录不真实发送，用于无短信账号的环境）与 aliyun（阿里云短信 SendSms RPC 接口）
   幂等：同一 msgId 在网关侧只发送一次（mock 用内存表记录；阿里云以 SignatureNonce = msgId 去重），避免通知重复发送 */
const https = require('https');
const crypto = require('crypto');

const sent = new Map(); // mock 网关已发送记录：msgId → { phone, at }

function mockSend(cfg, msg) {
  if (sent.has(msg.msgId)) return Promise.resolve({ ok: true, provider: 'mock', msgId: msg.msgId, duplicate: true });
  const rate = +cfg.mockFailRate || 0;
  if (rate > 0 && Math.random() < rate) return Promise.resolve({ ok: false, provider: 'mock', msgId: msg.msgId, error: '模拟网关：发送失败（测试故障注入）' });
  if (!/^1\d{10}$/.test(String(msg.phone))) return Promise.resolve({ ok: false, provider: 'mock', msgId: msg.msgId, error: '手机号格式不正确' });
  sent.set(msg.msgId, { phone: msg.phone, at: new Date().toISOString() });
  return Promise.resolve({ ok: true, provider: 'mock', msgId: msg.msgId });
}

function pct(s) { return encodeURIComponent(s).replace(/\+/g, '%20').replace(/\*/g, '%2A').replace(/%7E/g, '~'); }

function aliyunSend(cfg, msg) {
  const params = {
    AccessKeyId: cfg.accessKeyId || '', Action: 'SendSms', Format: 'JSON', RegionId: cfg.regionId || 'cn-hangzhou',
    SignatureMethod: 'HMAC-SHA1', SignatureNonce: msg.msgId, SignatureVersion: '1.0',
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), Version: '2017-05-25',
    PhoneNumbers: msg.phone, SignName: cfg.signName || '免费收银系统自配版', TemplateCode: cfg.templateCode || '',
    TemplateParam: JSON.stringify(msg.params || {})
  };
  if (!params.AccessKeyId || !cfg.accessKeySecret || !params.TemplateCode) return Promise.resolve({ ok: false, provider: 'aliyun', msgId: msg.msgId, error: '阿里云短信配置不完整（AccessKey / 模板）' });
  const qs = Object.keys(params).sort().map(k => pct(k) + '=' + pct(params[k])).join('&');
  const toSign = 'GET&%2F&' + pct(qs);
  const sig = crypto.createHmac('sha1', cfg.accessKeySecret + '&').update(toSign).digest('base64');
  const url = 'https://' + (cfg.endpoint || 'dysmsapi.aliyuncs.com') + '/?' + qs + '&Signature=' + pct(sig);
  return new Promise(resolve => {
    const req = https.get(url, { timeout: 8000 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(body); } catch (e) { /* 非 JSON 响应按失败处理 */ }
        if (j.Code === 'OK') resolve({ ok: true, provider: 'aliyun', msgId: msg.msgId, bizId: j.BizId, requestId: j.RequestId });
        else resolve({ ok: false, provider: 'aliyun', msgId: msg.msgId, error: (j.Code || 'HTTP ' + res.statusCode) + ' ' + (j.Message || '') });
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', e => resolve({ ok: false, provider: 'aliyun', msgId: msg.msgId, error: e.message }));
  });
}

/* 发送短信：cfg = settings.storedValue.sms，msg = { phone, content, msgId, params } */
function sendSms(cfg, msg) {
  cfg = cfg || {};
  const provider = cfg.provider === 'aliyun' ? 'aliyun' : 'mock';
  const p = provider === 'aliyun' ? aliyunSend(cfg, msg) : mockSend(cfg, msg);
  return Promise.resolve(p).catch(e => ({ ok: false, provider, msgId: msg.msgId, error: e.message }));
}

module.exports = { sendSms, mockStats: () => ({ sent: sent.size }) };
