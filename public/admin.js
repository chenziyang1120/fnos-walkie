/* 管理员控制台：口令只存内存，所有写操作都带 adminPin 走服务端鉴权 */
(function () {
  'use strict';

  var state = { pin: '' };

  function $(sel) { return document.querySelector(sel); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var toastTimer = null;
  function toast(msg, kind) {
    var box = $('#toast');
    box.textContent = msg;
    box.className = 'toast' + (kind ? ' ' + kind : '');
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.hidden = true; }, 3200);
  }

  function request(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', headers: {} };
    if (opts.body) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data || {} };
      });
    });
  }

  /* ---------------- 登录 ---------------- */

  function login() {
    var pin = $('#adminPin').value.trim();
    if (!pin) { toast('请填写管理员口令', 'warn'); $('#adminPin').focus(); return; }
    var btn = $('#loginBtn');
    btn.disabled = true;
    btn.textContent = '校验中…';
    request('/api/admin/check', { method: 'POST', body: { adminPin: pin } })
      .then(function (r) {
        if (r.status === 200 && r.data.ok) {
          state.pin = pin;
          $('#adminPin').value = '';
          $('#loginCard').hidden = true;
          $('#panel').hidden = false;
          toast('已登录', 'ok');
          loadRooms();
        } else {
          toast(r.data.error || '管理员口令不正确', 'err');
        }
      })
      .catch(function (e) { toast('连接失败：' + e.message, 'err'); })
      .then(function () {
        btn.disabled = false;
        btn.textContent = '进入控制台';
      });
  }

  function logout() {
    state.pin = '';
    $('#panel').hidden = true;
    $('#loginCard').hidden = false;
    $('#roomList').innerHTML = '<div class="empty">加载中…</div>';
    $('#ownerBox').hidden = true;
    toast('已退出');
    $('#adminPin').focus();
  }

  /* ---------------- 频道列表 ---------------- */

  function loadRooms() {
    request('/api/rooms')
      .then(function (r) {
        if (r.status !== 200) { toast(r.data.error || '读取频道失败', 'err'); return; }
        renderRooms(r.data.rooms || []);
      })
      .catch(function (e) { toast('连接失败：' + e.message, 'err'); });
  }

  function renderRooms(rooms) {
    var box = $('#roomList');
    box.innerHTML = '';
    if (!rooms.length) {
      box.innerHTML = '<div class="empty">还没有频道</div>';
      return;
    }
    rooms.forEach(function (room) {
      var row = document.createElement('div');
      row.className = 'room';

      var main = document.createElement('div');
      main.className = 'room-main';
      var name = document.createElement('div');
      name.className = 'room-name';
      name.textContent = room.name;
      var meta = document.createElement('div');
      meta.className = 'room-meta';
      meta.textContent = room.id + ' · ' + (room.online || 0) + ' 人在线 · ' + (room.locked ? '需要口令' : '无口令');
      main.appendChild(name);
      main.appendChild(meta);
      row.appendChild(main);

      if (room.builtin) {
        var tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = '内置';
        row.appendChild(tag);
      } else {
        var actions = document.createElement('div');
        actions.className = 'room-actions';

        var pinBtn = document.createElement('button');
        pinBtn.className = 'btn ghost small';
        pinBtn.type = 'button';
        pinBtn.textContent = '改口令';
        pinBtn.addEventListener('click', function () { changePin(room, pinBtn); });

        var delBtn = document.createElement('button');
        delBtn.className = 'btn danger small';
        delBtn.type = 'button';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', function () { removeRoom(room, delBtn); });

        actions.appendChild(pinBtn);
        actions.appendChild(delBtn);
        row.appendChild(actions);
      }

      box.appendChild(row);
    });
  }

  /* ---------------- 新建 / 改口令 / 删除 ---------------- */

  function createRoom() {
    var name = $('#newName').value.trim();
    var pin = $('#newPin').value.trim();
    if (!name) { toast('请填写频道名称', 'warn'); $('#newName').focus(); return; }

    var btn = $('#createBtn');
    btn.disabled = true;
    btn.textContent = '创建中…';
    request('/api/rooms', { method: 'POST', body: { name: name, pin: pin, adminPin: state.pin } })
      .then(function (r) {
        if (r.status === 200 && r.data.ok) {
          $('#newName').value = '';
          $('#newPin').value = '';
          toast('频道已创建', 'ok');
          if (r.data.ownerKey) {
            var box = $('#ownerBox');
            box.hidden = false;
            box.textContent = '「' + r.data.room.name + '」管理密钥（只显示这一次，请立即保存）：' + r.data.ownerKey;
          }
          loadRooms();
        } else {
          toast(r.data.error || '创建失败', 'err');
        }
      })
      .catch(function (e) { toast('创建失败：' + e.message, 'err'); })
      .then(function () {
        btn.disabled = false;
        btn.textContent = '创建频道';
      });
  }

  function changePin(room, btn) {
    var next = window.prompt('给「' + room.name + '」设置新口令（至少 6 位；留空并确定 = 取消口令）：', '');
    if (next === null) return;
    btn.disabled = true;
    request('/api/rooms/' + encodeURIComponent(room.id) + '/pin', {
      method: 'PUT',
      body: { pin: next.trim(), adminPin: state.pin },
    })
      .then(function (r) {
        if (r.status === 200 && r.data.ok) { toast('口令已更新', 'ok'); loadRooms(); }
        else { toast(r.data.error || '修改失败', 'err'); }
      })
      .catch(function (e) { toast('修改失败：' + e.message, 'err'); })
      .then(function () { btn.disabled = false; });
  }

  function removeRoom(room, btn) {
    if (!window.confirm('确定删除频道「' + room.name + '」？此操作不可恢复。')) return;
    btn.disabled = true;
    request('/api/rooms/' + encodeURIComponent(room.id), {
      method: 'DELETE',
      body: { adminPin: state.pin },
    })
      .then(function (r) {
        if (r.status === 200 && r.data.ok) { toast('频道已删除', 'ok'); loadRooms(); }
        else { toast(r.data.error || '删除失败', 'err'); }
      })
      .catch(function (e) { toast('删除失败：' + e.message, 'err'); })
      .then(function () { btn.disabled = false; });
  }

  /* ---------------- 绑定 ---------------- */

  $('#loginBtn').addEventListener('click', login);
  $('#adminPin').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') login();
  });
  $('#pinEye').addEventListener('click', function () {
    var input = $('#adminPin');
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    this.textContent = show ? '🙈' : '👁';
  });
  $('#logoutBtn').addEventListener('click', logout);
  $('#createBtn').addEventListener('click', createRoom);
  $('#reloadBtn').addEventListener('click', loadRooms);
  $('#newPin').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') createRoom();
  });
})();
