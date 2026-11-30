/**
 * 认证模块 v2.0
 * - 管理员：用户名 admin，密码 ww
 * - 普通用户：通过手机号注册，管理员审核后激活
 */

const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = 'ww';

let currentUserFallback = null;

// 全局 currentUser 别名
Object.defineProperty(window, 'currentUser', {
  get() { return currentUserFallback; },
  set(v) { currentUserFallback = v; },
  configurable: true,
  enumerable: true
});

async function initAuth() {
  // v5.93 多主体：先自检数据库迁移是否完成，未完成则阻止登录（否则全站查询会因缺 subject 列崩溃）
  if (typeof checkSubjectMigration === 'function') {
    const ok = await checkSubjectMigration();
    if (!ok) {
      showLoginPage();
      const hint = document.getElementById('login-subject-group');
      if (hint) {
        hint.innerHTML = '<div style="padding:12px;border-radius:8px;background:var(--danger-bg);color:var(--danger);font-size:13px;line-height:1.6;">' +
          '数据库迁移未就绪，暂无法登录。<br>请在 Supabase SQL Editor 依次执行：' +
          '<code>20261123_multi_subject.sql</code>（多主体基础）、' +
          '<code>20261127_account_subject.sql</code>（账号/权限按主体隔离）、' +
          '<code>20261130_role_permissions_subject.sql</code>（角色权限模板按主体隔离），然后刷新。</div>';
      }
      const sub = document.getElementById('login-subject');
      if (sub) sub.disabled = true;
      console.error('[Auth] 多主体迁移未执行，已阻止登录');
      return;
    }
  }

  // 不自动恢复会话：每次打开都显示登录页，避免共享/公共设备上直接以管理员态进入。
  // （满足"每次用网页登录默认显示登录页面"的诉求，也防止旧版缓存直接进 admin 的观感）
  let prefillUser = null;
  try {
    const s = localStorage.getItem('currentUser');
    if (s) prefillUser = JSON.parse(s).username;
  } catch (e) {}
  currentUserFallback = null;
  try { localStorage.removeItem('currentUser'); } catch (e) {}

  // 绑定登录表单
  const loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.addEventListener('submit', handleLogin);

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) logoutBtn.addEventListener('click', handleLogout);

  // 手机号输入 → 管理员时显示密码框
  const phoneInput = document.getElementById('login-phone');
  if (phoneInput) {
    phoneInput.addEventListener('input', function() {
      const pwdGroup = document.getElementById('login-password-group');
      if (pwdGroup) {
        const isAdmin = (this.value.trim() === ADMIN_USERNAME);
        pwdGroup.style.display = isAdmin ? 'block' : 'none';
        if (!isAdmin) document.getElementById('login-password').value = '';
      }
    });
  }

  // 注册链接
  const regBtn = document.getElementById('register-btn');
  if (regBtn) regBtn.addEventListener('click', openRegisterModal);

  // v5.58：刷新保持登录态——sessionStorage 在 F5 刷新后仍在、新开标签页/窗口为空。
  // 仅用 sessionStorage 恢复，绝不读 localStorage 自动恢复，避免旧版"直接进管理员态"回归。
  let restoredSession = null;
  try {
    const s = sessionStorage.getItem('inv_session');
    if (s) restoredSession = JSON.parse(s);
  } catch (e) {}

  if (restoredSession && restoredSession.id) {
    currentUserFallback = restoredSession;
    if (typeof loadPermissions === 'function') {
      loadPermissions(currentUserFallback)
        .then(function() { showApp(); })
        .catch(function() { showApp(); });
    } else {
      showApp();
    }
    return;
  }

  showLoginPage();
  // 预填上次登录账号（仅用户名，不自动登录）
  if (prefillUser && phoneInput) phoneInput.value = prefillUser;
  // v5.93 预选上次使用的主体
  const subSel = document.getElementById('login-subject');
  if (subSel && typeof getCurrentSubject === 'function') subSel.value = getCurrentSubject();
}

/**
 * 合并三源用户数据（Supabase → _appCache → localStorage）
 * 解决注册写入 Supabase 静默失败时用户只存在于 localStorage 的问题
 */
function mergeAllUserSources() {
  var userMap = {};

  // 1. localStorage（最低优先级）
  try {
    var ls = JSON.parse(localStorage.getItem('users') || '[]');
    ls.forEach(function(u) { if (u && u.username) userMap[u.username] = u; });
  } catch(e) {}

  // 2. _appCache（中优先级，覆盖 localStorage）
  if (typeof _appCache !== 'undefined' && _appCache.users) {
    _appCache.users.forEach(function(u) { if (u && u.username) userMap[u.username] = u; });
  }

  return Object.values(userMap);
}
window.mergeAllUserSources = mergeAllUserSources;

/** 登录处理 */
async function handleLogin(e) {
  if (e) e.preventDefault();
  const phone = document.getElementById('login-phone').value.trim();
  if (!phone) { showToast('请输入手机号码/账号', 'warning'); return; }

  // v5.93：读取登录页所选主体
  const subjectSel = document.getElementById('login-subject');
  const loginSubject = subjectSel ? subjectSel.value : 'train';
  if (loginSubject !== 'train' && loginSubject !== 'hq') {
    showToast('请选择有效的主体', 'warning'); return;
  }

  if (phone === ADMIN_USERNAME) {
    // admin 跨主体，登录时选哪个就进哪个
    setCurrentSubject(loginSubject);
    const password = document.getElementById('login-password').value;
    if (password !== ADMIN_PASSWORD) {
      showToast('管理员密码错误', 'error');
      return;
    }
    // 管理员固定 id=1，与数据库 users 表对齐（否则审计日志 user_id 写不进去）
    currentUserFallback = { id: 1, username: 'admin', name: '系统管理员', role: 'admin', status: 'active' };
    localStorage.setItem('currentUser', JSON.stringify(currentUserFallback));
    try { sessionStorage.setItem('inv_session', JSON.stringify(currentUserFallback)); } catch (e) {}
    await loadPermissions(currentUserFallback);
    showApp();
    return;
  }

  // v6.16：先把会话主体切到登录所选主体，确保 getUsers()/权限查询都按本主体过滤。
  setCurrentSubject(loginSubject);

  // 普通用户登录 — 云端账号为准（已按 subject 过滤：本主体 + shared admin）
  let users = [];
  try {
    if (typeof SupaDB !== 'undefined' && SupaDB.getUsers) {
      const cloudUsers = await SupaDB.getUsers();
      if (cloudUsers && cloudUsers.length) users = cloudUsers;
    }
  } catch (e) {
    console.warn('[Auth] SupaDB.getUsers() failed:', e.message);
  }
  // 云端不可用时用本地缓存兜底，但只取本主体/无 subject 的历史记录，防止串主体
  if (!users.length) {
    const localUsers = mergeAllUserSources().filter(function (u) {
      return !u.subject || u.subject === loginSubject || u.subject === 'shared';
    });
    users = localUsers;
  }

  var user = users.find(function(u) { return u.username === phone; });

  if (!user) {
    showToast('该账号未注册，请先注册', 'warning');
    return;
  }
  if (user.status !== 'active') {
    showToast('您的账号正在等待管理员审核，请稍后再试', 'warning');
    return;
  }
  // v6.16：账号按主体隔离。本主体账号或跨主体 admin(shared) 放行；其他主体账号拒绝。
  const userSubject = (user && user.subject) ? user.subject : 'train';
  if (userSubject !== loginSubject && userSubject !== 'shared') {
    showToast('该账号无权访问此主体，请联系管理员', 'warning');
    return;
  }
  currentUserFallback = {
    id: user.id,
    username: user.username,
    name: user.name || user.username,
    role: user.role || 'staff',
    status: 'active'
  };
  localStorage.setItem('currentUser', JSON.stringify(currentUserFallback));
  // v5.58：刷新保持登录态——仅写入 sessionStorage（F5 刷新保留、新开标签页清空）
  try { sessionStorage.setItem('inv_session', JSON.stringify(currentUserFallback)); } catch (e) {}
  // 权限必须在渲染前就绪，否则首帧按钮显隐会用兜底映射
  await loadPermissions(currentUserFallback);
  showApp();
}

// ===== v6.22：注册弹窗主体按钮 + 角色随主体联动 =====
// train=遇见美好列车（系统角色） / hq=遇见美好总部（业务身份，同时写 user_permissions.hq_role_*）
var REG_SUBJECT_NAME = { train: '遇见美好列车', hq: '遇见美好总部' };
var REG_SUBJECT_ROLES = {
  train: [
    { value: 'staff', label: '员工' },
    { value: 'purchase', label: '采购员' },
    { value: 'warehouse', label: '仓库管理员' },
    { value: 'finance', label: '财务' }
  ],
  hq: [
    { value: 'anchor', label: '主播' },
    { value: 'sales', label: '销售' },
    { value: 'planner', label: '计调' },
    { value: 'wh', label: '仓库' },
    { value: 'staff', label: '员工' }  // v6.23：普通查看角色，无业务动作权限
  ]
};
var regSelectedSubject = '';

/** 按主体重建角色下拉（切换主体时先清空，防止跨主体残留值） */
function renderRegRoles(subject) {
  var sel = document.getElementById('reg-role');
  if (!sel) return;
  var list = REG_SUBJECT_ROLES[subject] || [];
  var html = '<option value="">' + (subject ? '请选择角色' : '请先选择申请主体') + '</option>';
  list.forEach(function (r) {
    html += '<option value="' + r.value + '">' + r.label + '</option>';
  });
  sel.innerHTML = html;
  sel.value = '';
  var label = document.getElementById('reg-role-label');
  if (label) {
    label.innerHTML = '选择角色 * ' + (subject
      ? '<span style="font-weight:400;color:var(--text-muted);font-size:12px;">（' + (REG_SUBJECT_NAME[subject] || '') + '）</span>'
      : '');
  }
}

/** 打开注册弹窗 */
function openRegisterModal() {
  const modal = document.getElementById('modal-register');
  if (!modal) { showToast('注册功能暂不可用', 'error'); return; }
  const form = document.getElementById('register-form');
  if (form) form.reset();
  // 主体按钮默认都不选中（必填项），角色下拉回到未选状态
  regSelectedSubject = '';
  var btns = document.querySelectorAll('#modal-register .reg-subject-btn');
  btns.forEach(function (b) { b.classList.remove('btn-accent'); });
  renderRegRoles('');
  btns.forEach(function (btn) {
    btn.onclick = function () {
      regSelectedSubject = btn.getAttribute('data-subject');
      btns.forEach(function (b) { b.classList.toggle('btn-accent', b === btn); });
      renderRegRoles(regSelectedSubject);
    };
  });
  openModal('modal-register');

  // 绑定提交按钮（移除旧事件）
  const saveBtn = document.getElementById('register-submit-btn');
  if (!saveBtn) return;
  const newSave = saveBtn.cloneNode(true);
  saveBtn.parentNode.replaceChild(newSave, saveBtn);
  newSave.addEventListener('click', submitRegistration);
}

/** 提交注册 */
async function submitRegistration() {
  const phone = document.getElementById('reg-phone').value.trim();
  const name = document.getElementById('reg-name').value.trim();
  const role = document.getElementById('reg-role').value;
  let description = document.getElementById('reg-description').value.trim();

  // v6.22：主体必选，角色必须属于所选主体（切换主体时下拉会重建，杜绝跨主体残留）
  if (regSelectedSubject !== 'train' && regSelectedSubject !== 'hq') {
    showToast('请选择申请主体', 'warning'); return;
  }
  const subjectName = REG_SUBJECT_NAME[regSelectedSubject];
  if (!phone) { showToast('请输入手机号码', 'warning'); return; }
  if (phone.length < 5) { showToast('请输入有效的手机号码', 'warning'); return; }
  if (!name) { showToast('请输入姓名', 'warning'); return; }
  if (!role) { showToast('请选择角色', 'warning'); return; }
  var allowedRoles = (REG_SUBJECT_ROLES[regSelectedSubject] || []).map(function (r) { return r.value; });
  if (allowedRoles.indexOf(role) < 0) {
    showToast('角色与申请主体不匹配，请重新选择角色', 'warning');
    renderRegRoles(regSelectedSubject);
    return;
  }
  if (!description) description = '';
  if (phone === ADMIN_USERNAME) {
    showToast('该账号为系统保留账号', 'warning');
    return;
  }

  // v6.22：重复校验按主体独立 —— 云端权威查询 (subject, username)。
  // 同一手机号可在 train / hq 各注册一次互不冲突；同一主体内重复才拒绝。
  var dup = false;
  try {
    var rawSb = (typeof _rawSupabase === 'function') ? _rawSupabase() : null;
    if (!rawSb) throw new Error('云端客户端未就绪');
    var res = await rawSb.from('users').select('username')
      .eq('username', phone).eq('subject', regSelectedSubject).limit(1);
    if (res && res.error) throw new Error(res.error.message);
    dup = !!(res && res.data && res.data.length);
  } catch (e) {
    console.warn('[Auth] 注册查重失败:', e && e.message);
    showToast('无法连接服务器校验账号是否重复，请稍后重试', 'error');
    return;
  }
  if (dup) {
    showToast('该手机号已在' + subjectName + '注册', 'warning'); return;
  }
  // 本地缓存兜底（按主体过滤，避免跨主体同名误报）
  var allUsers = (typeof mergeAllUserSources === 'function')
    ? mergeAllUserSources()
    : JSON.parse(localStorage.getItem('users') || '[]');
  var sameKey = function (u) { return u.username === phone && (u.subject || 'train') === regSelectedSubject; };
  if (allUsers.find(sameKey)) {
    showToast('该手机号已在' + subjectName + '注册', 'warning'); return;
  }

  const newUser = {
    id: Date.now(),
    username: phone,
    name: name,
    role: role,
    description: description,
    status: 'pending',
    subject: regSelectedSubject,
    created_at: new Date().toISOString()
  };

  // v6.22：getSupabase() 写入包装会强制把 subject 覆盖为「当前主体」，而注册发生在
  // 登录前（当前主体默认为 train）。故临时切到所选主体写库，写完 finally 立即恢复，
  // 不影响登录页的主体选择与后续登录流程。
  var origSubject = (typeof getCurrentSubject === 'function') ? getCurrentSubject() : 'train';
  var savedUser = null;
  try {
    if (typeof setCurrentSubject === 'function') setCurrentSubject(regSelectedSubject);
    if (typeof SupaDB !== 'undefined' && SupaDB.createUser) {
      savedUser = await SupaDB.createUser(newUser);
      console.log('[Auth] 用户注册已同步到 Supabase:', regSelectedSubject, phone);
      // hq 身份写入 user_permissions（hq_role_xxx），管理员审核后直接生效。
      // staff=普通员工不是业务身份，不写身份权限，以便走角色默认查看权限兜底。
      if (regSelectedSubject === 'hq' && role !== 'staff' && savedUser && savedUser.id) {
        var sb = (typeof getSupabase === 'function') ? getSupabase() : null;
        if (sb) {
          var ir = await sb.from('user_permissions').insert({
            user_id: savedUser.id, permission: 'hq_role_' + role
          });
          if (ir && ir.error) console.warn('[Auth] 写入 hq 身份失败:', ir.error.message);
        }
      }
    }
  } catch (e) {
    console.warn('[Auth] SupaDB.createUser() failed:', e.message);
  } finally {
    if (typeof setCurrentSubject === 'function') setCurrentSubject(origSubject);
  }
  const cloudOk = !!savedUser;

  // 2. 本地仅作会话级缓存，不作为数据来源（按主体独立保留，跨主体同名不冲突）
  var lsUsers = JSON.parse(localStorage.getItem('users') || '[]');
  if (!lsUsers.find(sameKey)) lsUsers.push(newUser);
  localStorage.setItem('users', JSON.stringify(lsUsers));
  if (typeof _appCache !== 'undefined') {
    if (!_appCache.users) _appCache.users = [];
    if (!_appCache.users.find(sameKey)) _appCache.users.push(newUser);
  }

  closeModal();
  checkNotifications();
  if (cloudOk) {
    showToast('注册成功！已提交至' + subjectName + '，请等待管理员审核授权', 'success');
  } else {
    showToast('注册信息已暂存本地，但未能写入云端（网络异常），其他设备暂不可见，请联网后重试。', 'warning', 5000);
  }
}

function handleLogout() {
  const doLogout = function() {
    currentUserFallback = null;
    try { localStorage.removeItem('currentUser'); } catch (e) {}
    try { sessionStorage.removeItem('inv_session'); } catch (e) {}
    try { sessionStorage.removeItem('inv_subject'); } catch (e) {}
    clearPermissionCache();
    // v5.93：清空业务缓存，防止切换主体时看到上一主体的残留数据
    if (typeof _appCache !== 'undefined') {
      ['inventory','purchaseOrders','stockInRecords','stockOutRecords','requisitions',
       'inventoryAdjustments','lossRecords','nonPurchaseStockIns','tourNames',
       'consumptionStandards','settings','categories'].forEach(function(k) {
        if (Array.isArray(_appCache[k])) _appCache[k] = [];
      });
    }
    showLoginPage();
  };
  if (typeof showConfirm === 'function') {
    showConfirm('确定要退出登录吗？', doLogout, { confirmText: '确认退出', danger: false, icon: '🚪' });
  } else {
    doLogout();
  }
}

async function showApp() {
  // v6.1：总部(hq)登录后进专属定制系统 hq-app.html（设计稿落地、4归属贯穿全模块）。
  // 列车(train)走原流程一行不变。hq-app.html 是独立页，列车主体零影响。
  if (typeof getCurrentSubject === 'function' && getCurrentSubject() === 'hq') {
    try { window.location.replace('hq-app.html'); }
    catch (e) { window.location.href = 'hq-app.html'; }
    return;
  }
  const lp = document.getElementById('login-page');
  const ac = document.getElementById('app-container');
  if (lp) lp.style.display = 'none';
  if (ac) ac.style.display = 'flex';
  updateUserDisplay();
  updateMenuByRole();
  checkNotifications();
  if (typeof initNavigation === 'function') initNavigation();

  // 等待 Supabase 数据同步完成（最多 6 秒），参考 V3 数据看板模式
  // v5.82：同步即使超时也不放弃——完成的那一刻自动重渲染当前模块，
  // 根治「数据库恢复/冷启动慢 → 6秒竞速放弃 → 页面一直空白」的问题
  if (typeof syncFromSupabase === 'function') {
    let syncTimedOut = false;
    const syncPromise = Promise.resolve().then(function() { return syncFromSupabase(); })
      .then(function() {
        console.log('[Auth] Supabase 数据同步完成');
      })
      .catch(function(e) {
        console.warn('[Auth] Supabase 同步失败，使用本地缓存:', e && e.message);
      });
    try {
      await Promise.race([
        syncPromise,
        new Promise(function(_, reject) { setTimeout(function() { reject(new Error('Sync timeout 6s')); }, 6000); })
      ]);
    } catch(e) {
      syncTimedOut = true;
      console.warn('[Auth] Supabase 同步超 6 秒（冷启动/网络慢），先用本地缓存渲染，同步完成后自动刷新当前模块');
    }
    // 若 6 秒内没同步完：等它真正完成后再重渲染当前模块（此时缓存已被云端数据覆盖）
    syncPromise.then(function() {
      if (syncTimedOut) {
        try {
          if (typeof loadModuleData === 'function' && typeof getCurrentModule === 'function') {
            loadModuleData(getCurrentModule());
          } else if (typeof loadDashboard === 'function') {
            loadDashboard();
          }
        } catch(e) { console.warn('[Auth] 同步后重渲染失败:', e); }
      }
    });
  }

  if (typeof loadDashboard === 'function') loadDashboard();
}

function showLoginPage() {
  const lp = document.getElementById('login-page');
  const ac = document.getElementById('app-container');
  if (lp) lp.style.display = 'grid';
  if (ac) ac.style.display = 'none';
  const phoneInput = document.getElementById('login-phone');
  if (phoneInput) phoneInput.value = '';
  const pwdGroup = document.getElementById('login-password-group');
  if (pwdGroup) { pwdGroup.style.display = 'none'; document.getElementById('login-password').value = ''; }
}

function updateUserDisplay() {
  const u = currentUserFallback;
  if (!u) return;
  const nameEl = document.getElementById('user-name'); if (nameEl) nameEl.textContent = u.name;
  const roleEl = document.getElementById('user-role'); if (roleEl) roleEl.textContent = (getRoleName(u.role) || u.role);
  // v5.93 显示当前主体
  const badge = document.getElementById('current-subject-badge');
  if (badge && typeof getSubjectName === 'function') {
    badge.textContent = getSubjectName();
    badge.style.background = getCurrentSubject() === 'hq' ? '#e1f5ee' : '#e6f1fb';
    badge.style.color = getCurrentSubject() === 'hq' ? '#0f6e56' : '#185fa5';
  }
  // Avatar: keep default SVG, no emoji replacement
}

function getRoleName(role) {
  const names = { admin:'管理员', purchase:'采购员', warehouse:'仓库管理员', finance:'财务', staff:'员工' };
  return names[role] || role;
}

// ============================================================
// 权限系统 v5.43
// 数据库为唯一权威：user_permissions（个人授权，优先）> role_permissions（角色授权）
// 内置映射仅作为「数据库不可达」时的兜底
// ============================================================

/** 兜底角色权限（与数据库 role_permissions 默认值保持一致） */
function getPermissionsForRole(role) {
  const permissions = {
    admin: ['all'],
    purchase: ['view_dashboard','view_inventory','view_categories','view_purchase','view_reports','view_analytics',
               'create_purchase','edit_purchase','delete_purchase','supplement_info','manage_categories','export_reports'],
    warehouse: ['view_dashboard','view_inventory','view_categories','view_stockin','view_stockout','view_reports','view_analytics',
                'edit_inventory','manage_inventory','adjust_stock','confirm_stockin','confirm_stockout',
                'approve_requisition','supplement_info','manage_categories','export_reports'],
    finance: ['view_dashboard','view_inventory','view_categories','view_purchase','view_stockin','view_requisition','view_stockout',
              'view_reports','view_analytics','view_history','view_monthly','export_reports'],
    staff: ['view_dashboard','view_inventory','view_requisition','view_stockout',
            'create_requisition','edit_requisition','withdraw_requisition']
  };
  return permissions[role] || permissions['staff'];
}

/** 已加载的有效权限集合（Set），null 表示尚未从数据库加载 */
let _permSet = null;
let _permOwner = null;   // 权限集合归属的用户标识
let _permSource = 'none'; // 'db' | 'cache' | 'fallback' | 'none'

/** 生成用户标识（兼容 id 为数字/字符串/undefined 的情况） */
function _permKeyOf(u) {
  if (!u) return null;
  return String(u.id != null ? u.id : u.username) + '|' + (u.role || '');
}

/**
 * 从数据库加载当前用户的有效权限
 * 成功后写入内存 + localStorage，供刷新后首帧同步使用
 */
async function loadPermissions(user) {
  user = user || currentUserFallback;
  if (!user) return null;
  const key = _permKeyOf(user);

  // 管理员固定全权，无需查库
  if (user.role === 'admin') {
    _permSet = new Set(['all']);
    _permOwner = key; _permSource = 'db';
    return _permSet;
  }

  // 1) 先用 localStorage 里的上次结果，保证首帧渲染不丢权限
  try {
    const cached = JSON.parse(localStorage.getItem('permCache') || 'null');
    if (cached && cached.key === key && Array.isArray(cached.perms)) {
      _permSet = new Set(cached.perms);
      _permOwner = key; _permSource = 'cache';
    }
  } catch (e) { /* ignore */ }

  // 2) 再查数据库刷新
  try {
    if (typeof SupaDB !== 'undefined' && SupaDB.getEffectivePermissions) {
      const res = await SupaDB.getEffectivePermissions(user.id, user.role);
      // 兼容两种返回：{permissions,source} 或 直接数组
      const perms = Array.isArray(res) ? res : (res && res.permissions) || null;
      const src = (res && res.source) || 'db';
      if (perms && perms.length > 0) {
        _permSet = new Set(perms);
        _permOwner = key; _permSource = 'db:' + src;
        localStorage.setItem('permCache', JSON.stringify({ key: key, perms: perms }));
        console.log('[Auth] 权限已加载 [' + src + '] (' + perms.length + '):', perms.join(', '));
        return _permSet;
      }
      console.warn('[Auth] 数据库未配置该角色权限(' + user.role + ')，使用兜底映射');
    }
  } catch (e) {
    console.warn('[Auth] 权限加载失败，使用兜底映射:', e.message);
  }

  // 3) 数据库不可达且无缓存 → 兜底
  if (!_permSet || _permOwner !== key) {
    _permSet = new Set(getPermissionsForRole(user.role || 'staff'));
    _permOwner = key; _permSource = 'fallback';
  }
  return _permSet;
}

/** 清空权限缓存（退出登录 / 管理员改权限后调用） */
function clearPermissionCache() {
  _permSet = null; _permOwner = null; _permSource = 'none';
  try { localStorage.removeItem('permCache'); } catch (e) { /* ignore */ }
}

/** 管理员修改权限后，刷新当前用户权限并重绘界面 */
async function refreshPermissions() {
  clearPermissionCache();
  await loadPermissions(currentUserFallback);
  if (typeof updateMenuByRole === 'function') updateMenuByRole();
  if (typeof refreshCurrentModule === 'function') refreshCurrentModule();
}

function hasPermission(permission) {
  if (!currentUserFallback) return false;
  if (currentUserFallback.role === 'admin') return true;

  const key = _permKeyOf(currentUserFallback);

  // 权限集合未加载或不属于当前用户 → 临时用兜底映射，并异步补加载
  if (!_permSet || _permOwner !== key) {
    loadPermissions(currentUserFallback);
    const fb = getPermissionsForRole(currentUserFallback.role || 'staff');
    return fb.indexOf(permission) !== -1 || fb.indexOf('all') !== -1;
  }

  if (_permSet.has('all')) return true;
  if (_permSet.has(permission)) return true;

  // 兼容历史点号写法：inventory.adjust ↔ adjust_stock
  const alias = {
    'inventory.adjust': 'adjust_stock',
    'inventory.edit': 'edit_inventory',
    'create_category': 'manage_categories',
    'purchase.create': 'create_purchase'
  };
  if (alias[permission] && _permSet.has(alias[permission])) return true;

  return false;
}

/** 当前权限来源，供调试与自检 */
function getPermissionInfo() {
  return {
    user: currentUserFallback ? currentUserFallback.username : null,
    role: currentUserFallback ? currentUserFallback.role : null,
    source: _permSource,
    permissions: _permSet ? Array.from(_permSet) : []
  };
}

function getCurrentUser() { return currentUserFallback; }
function isLoggedIn() { return currentUserFallback !== null; }

/**
 * 检查待审核注册用户数量，更新通知铃铛
 */
function checkNotifications() {
  const badge = document.getElementById('notification-badge');
  if (!badge) return;
  try {
    // 合并三源用户数据，确保不遗漏任何注册
    let users = mergeAllUserSources();
    const pendingCount = users.filter(u => u.status === 'pending').length;
    if (pendingCount > 0) {
      badge.textContent = pendingCount;
      badge.style.display = 'flex';
    } else {
      badge.style.display = 'none';
    }
  } catch(e) { badge.style.display = 'none'; }
}

// 通知铃铛点击 → 管理员跳转到账号管理
document.addEventListener('DOMContentLoaded', function() {
  const notifBtn = document.getElementById('notification-btn');
  if (notifBtn) {
    notifBtn.addEventListener('click', function() {
      if (typeof switchModule === 'function' && currentUserFallback && currentUserFallback.role === 'admin') {
        switchModule('admin-users');
      } else {
        showToast('暂无新通知', 'info');
      }
    });
  }
});

// 导出
window.initAuth = initAuth;
window.getCurrentUser = getCurrentUser;
window.isLoggedIn = isLoggedIn;
window.hasPermission = hasPermission;
window.getPermissionsForRole = getPermissionsForRole;
window.loadPermissions = loadPermissions;
window.refreshPermissions = refreshPermissions;
window.clearPermissionCache = clearPermissionCache;
window.getPermissionInfo = getPermissionInfo;
window.handleLogin = handleLogin;
window.showApp = showApp;
window.showLoginPage = showLoginPage;
window.updateUserDisplay = updateUserDisplay;
window.updateMenuByRole = function(){
  try {
    const u = currentUserFallback; if (!u) return;
    const isAdmin = (u.role === 'admin');
    // v6.17：菜单显隐完全由权限勾选驱动，不再用角色硬编码白名单。
    //   勾了 view_* → 出现对应模块菜单；页面内按钮由动作权限控制（见各模块 hasPermission）。
    //   管理员固定全权（hasPermission 对 admin 恒 true，且这里额外保证全显）。
    const moduleViewPerm = {
      'dashboard': 'view_dashboard',
      'inventory': 'view_inventory',
      'categories': 'view_categories',
      'purchase': 'view_purchase',
      'stock-in': 'view_stockin',
      'requisition': 'view_requisition',
      'stock-out': 'view_stockout',
      'monthly-summary': 'view_monthly',
      'reports': 'view_reports',
      'analytics': 'view_analytics',
      'history': 'view_history',
      'admin-users': 'view_users',
      'admin-roles': 'view_roles',
      'admin-settings': 'admin_settings'
    };
    document.querySelectorAll('.nav-item').forEach(item => {
      const m = item.dataset.module;
      if (!m) return;
      let show = isAdmin;
      if (!show && moduleViewPerm[m] && typeof hasPermission === 'function') {
        show = hasPermission(moduleViewPerm[m]);
      }
      item.style.display = show ? 'flex' : 'none';
    });
    // 系统管理分区：admin 恒显示；非 admin 当区内有可见菜单项时才显示（如给财务单独授权 view_users）
    document.querySelectorAll('.admin-only').forEach(function(section){
      if (isAdmin) { section.style.display = 'block'; return; }
      const anyVisible = Array.prototype.slice.call(section.querySelectorAll('.nav-item')).some(function(it){
        return it.style.display !== 'none';
      });
      section.style.display = anyVisible ? 'block' : 'none';
    });
    // 登录后按角色/权限显隐「新建领用单」等动作按钮（DOMContentLoaded 阶段 currentUser 为空会误隐藏）
    if (typeof updateRequisitionCreateBtnVisibility === 'function') updateRequisitionCreateBtnVisibility();
  } catch(e){}
};
