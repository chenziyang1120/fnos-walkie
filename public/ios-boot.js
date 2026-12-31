/**
 * iOS 专用启动引导
 *
 * iOS 的 WKWebView 把 file:// 视为非安全上下文（Android 不是），
 * 在 HBuilderX 打包的 iOS App 里直接跑本地页面时 navigator.mediaDevices 不存在，
 * 按住说话必然失败。所以 iOS 壳只做一件事：引导用户填 HTTPS 服务器地址，
 * 把真正的页面从服务器加载（此时是 https，麦克风可用）。
 */
(function () {
  'use strict';

  var ua = navigator.userAgent || '';
  var isIOS = /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return;
  if (location.protocol !== 'file:') return;   // 只在 App 本地页面里生效

  var KEY = 'fnos-walkie:server';

  function getSaved() {
    try {
      if (window.plus && window.plus.storage) {
        var v = window.plus.storage.getItem(KEY);
        if (v) return v;
      }
    } catch (e) { /* ignore */ }
    try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; }
  }

  function save(v) {
    try {
      if (window.plus && window.plus.storage) window.plus.storage.setItem(KEY, v);
    } catch (e) { /* ignore */ }
    try { localStorage.setItem(KEY, v); } catch (e) { /* ignore */ }
  }

  function go(url) {
    location.replace(url.replace(/\/+$/, '') + '/');
  }

  function renderGuide(saved) {
    var overlay = document.createElement('div');
    overlay.id = 'iosBootOverlay';
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:9999', 'background:#0b1220',
      'color:#e8eefc', 'display:flex', 'flex-direction:column', 'justify-content:center',
      'gap:16px', 'padding:32px 24px', 'box-sizing:border-box',
      'font-family:-apple-system,"PingFang SC",sans-serif',
      '-webkit-user-select:none'
    ].join(';');

    var h1 = document.createElement('div');
    h1.style.cssText = 'font-size:20px;font-weight:600';
    h1.textContent = '连接服务器';
    overlay.appendChild(h1);

    var p = document.createElement('div');
    p.style.cssText = 'font-size:13px;line-height:1.7;color:#8fa1c0';
    p.textContent = 'iOS 不允许在 App 本地页面里使用麦克风，所以要先填服务器的 HTTPS 地址，页面会从服务器加载。';
    overlay.appendChild(p);

    var input = document.createElement('input');
    input.type = 'url';
    input.placeholder = 'https://192.168.1.10:28088';
    input.value = /^https:/i.test(saved || '') ? saved : '';
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:14px;border-radius:12px;' +
      'border:1px solid #22304d;background:#121c2f;color:#e8eefc;font-size:15px';
    overlay.appendChild(input);

    var hint = document.createElement('div');
    hint.style.cssText = 'font-size:12px;color:#ffb020';
    hint.textContent = '必须是 https:// 开头，http 在 iOS 上无法录音';
    overlay.appendChild(hint);

    var btn = document.createElement('button');
    btn.textContent = '连接';
    btn.style.cssText = 'padding:14px;border:none;border-radius:12px;font-size:15px;font-weight:600;' +
      'background:linear-gradient(145deg,#2ee6a8,#1a8f68);color:#062218';
    btn.onclick = function () {
      var v = (input.value || '').trim();
      if (!/^https:\/\//i.test(v)) {
        hint.textContent = '请填写 https:// 开头的地址';
        return;
      }
      save(v.replace(/\/+$/, ''));
      go(v);
    };
    overlay.appendChild(btn);

    var tip = document.createElement('div');
    tip.style.cssText = 'font-size:12px;line-height:1.7;color:#55647f';
    tip.textContent = '还没有 HTTPS？在 NAS 上执行 bash deploy/gen-cert.sh 生成证书，并把 ca.crt 装进本机、在「设置 → 通用 → 关于本机 → 证书信任设置」里打开。';
    overlay.appendChild(tip);

    document.body.appendChild(overlay);
  }

  function boot() {
    var saved = getSaved();
    if (/^https:\/\//i.test(saved)) {
      go(saved);
      return;
    }
    renderGuide(saved);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
