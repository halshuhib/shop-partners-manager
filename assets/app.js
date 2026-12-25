'use strict';
const C = window.ShopCore;
const LS_KEY = 'shopPartnersManager.v1';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const todayISO = () => new Date().toISOString().slice(0, 10);

function blankState() {
  return {
    settings: { shopName:'', managerName:'', currency:'ر.س', fiscalStartMonth:1, partners:[], setupDone:false },
    income:[], expenses:[],
    fixed:['إيجار المحل','رخصة المحل','الزكاة','السجل التجاري','جوال','إنترنت','كهرباء','مياه','نثريات']
      .map(name => ({id:uid()+name, name, annual:null, archived:false})),
    workers:[], distributions:[], audit:[], users:[], members:[],
    firebaseConfig:null,       // تجاوز المدير على هذا الجهاز (يتقدم على المضمّن)
    firebaseDisabled:false     // إيقاف المزامنة على هذا الجهاز رغم وجود إعدادات مضمّنة
  };
}
let state = loadLocal();
let session = null;          // {email,name,role,perms,uid?}
let pendingActivation = null; // {email,uid,reason} لحساب سحابي بلا عضوية فاعلة
let authScreen = 'login';    // 'login' | 'signup' (إنشاء حساب سحابي جديد)
let cloud = null;            // {auth,db,configKey} عند تفعيل المزامنة
/* إعدادات Firebase الفعّالة: تجاوز المدير، وإلا المضمّنة في assets/config.js،
   وإلا لا مزامنة ويبقى الوضع محليًا موسومًا بصدق. */
const embeddedFirebaseConfig = () => window.SHOP_FIREBASE_CONFIG || null;
const effectiveFirebaseConfig = () =>
  C.effectiveFirebaseConfig(embeddedFirebaseConfig(), state.firebaseConfig, state.firebaseDisabled);
const firebaseConfigSource = () => state.firebaseDisabled ? 'disabled'
  : C.validFirebaseConfig(state.firebaseConfig) ? 'override'
  : C.validFirebaseConfig(embeddedFirebaseConfig()) ? 'embedded' : 'none';
let view = 'dashboard';
let selYear = new Date().getFullYear(), selMonth = new Date().getMonth() + 1;
let importPreview = null;

function loadLocal() {
  try { const raw = localStorage.getItem(LS_KEY);
    if (raw) { const s = Object.assign(blankState(), JSON.parse(raw));
      if (!Array.isArray(s.members)) s.members = [];
      return s; } }
  catch (e) { /* حالة تالفة: نبدأ فارغًا ونُعلم المستخدم عند أول حفظ */ }
  return blankState();
}
function saveLocal() { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
async function persist(collection, item) {
  saveLocal();
  if (cloud && item && item.id) {
    await cloud.db.collection(collection).doc(item.id).set(JSON.parse(JSON.stringify(item)));
  }
}
async function persistSettings() {
  saveLocal();
  if (cloud) await cloud.db.collection('settings').doc('main').set(JSON.parse(JSON.stringify(state.settings)));
}
async function audit(action, detail) {
  const entry = { id:uid(), at:new Date().toISOString(), actor: session ? (session.name || session.email) : '—', action, detail };
  state.audit.unshift(entry); state.audit = state.audit.slice(0, 500);
  await persist('audit', entry);
}
const isManager = () => session && session.role === 'manager';
const can = perm => isManager() || (session && session.perms && session.perms[perm]);
const fmt = n => (n === null || n === undefined || n === '') ? '--'
  : Number(n).toLocaleString('ar-SA', {maximumFractionDigits:2}) + ' ' + esc(state.settings.currency || '');
const incomeBreakdown = i => { const p = C.incomeParts(i);
  return 'نقدًا ' + fmt(p.cash) + ' · شبكة ' + fmt(p.card) +
    (p.unclassified ? ' · غير مصنّف ' + fmt(p.unclassified) : '') + ' · المجموع ' + fmt(p.total); };

let modalSeq = 0;
function showModal(title, bodyHtml, actions) {
  const seq = ++modalSeq;
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  const box = $('#modalActions'); box.innerHTML = '';
  (actions || [{label:'حسنًا'}]).forEach(a => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = a.label;
    if (a.cls) b.className = a.cls;
    b.onclick = async () => { if (a.onClick) { const r = await a.onClick(); if (r === false) return; }
      /* إن فتح الإجراء منبثقًا جديدًا (نجاح/خطأ) لا يُخفى بضغطة التأكيد نفسها */
      if (modalSeq === seq) $('#modal').hidden = true; };
    box.appendChild(b);
  });
  $('#modal').hidden = false;
}
function info(title, msg) { showModal(title, '<p>' + esc(msg) + '</p>'); }
function errorPopup(code, msg, next) {
  showModal('حدثت مشكلة', '<p>' + esc(msg) + '</p><p>' + esc(next || 'راجع البيانات ثم حاول مرة أخرى.') +
    '</p><p>رمز الخطأ: <code>' + esc(code) + '</code></p>',
    [{label:'نسخ رمز الخطأ', cls:'secondary', onClick:() => { navigator.clipboard && navigator.clipboard.writeText(code); return false; }},
     {label:'حسنًا'}]);
}
function confirmNamed(title, body, confirmLabel, onConfirm) {
  showModal(title, '<p>' + esc(body) + '</p>',
    [{label:'إلغاء', cls:'secondary'}, {label:confirmLabel, cls:'danger', onClick:onConfirm}]);
}
async function hashPass(pass, salt) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pass));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
}
function pwField(id, label) {
  return '<label for="' + id + '">' + esc(label) + '</label><div class="pw-wrap">' +
    '<input id="' + id + '" type="password" autocomplete="off">' +
    '<button type="button" aria-label="إظهار كلمة المرور" data-eye="' + id + '">👁️</button></div>';
}
function wireEyes(root) {
  (root || document).querySelectorAll('[data-eye]').forEach(b => b.onclick = () => {
    const i = document.getElementById(b.dataset.eye); i.type = i.type === 'password' ? 'text' : 'password'; i.focus();
  });
}

function renderHeader() {
  $('#shopTitle').textContent = state.settings.shopName || 'مدير المحل والشركاء';
  $('#sessionLine').textContent = session
    ? (session.name || session.email) + ' — ' + (isManager() ? 'مدير' : 'شريك/مستخدم')
    : 'برنامج خاص بمحلك وشركائك';
  $('#syncBadge').textContent = cloud ? 'المزامنة مفعّلة'
    : effectiveFirebaseConfig() ? 'المزامنة مهيأة — سجّل الدخول بحسابك السحابي'
    : 'محلي فقط — المزامنة غير مفعّلة بعد';
  $('#signOutBtn').hidden = !session;
}
const NAV = [
  ['اليومية', [['dashboard','لوحة الشهر'],['income','الدخل اليومي'],['expenses','المصاريف اليومية']]],
  ['التشغيل', [['fixed','المصاريف الثابتة'],['workers','العمال وتكاليفهم']]],
  ['الإغلاق', [['closing','الإغلاق والتوزيع'],['stats','الإحصاءات']]],
  ['الإدارة', [['transfer','الاستيراد والتصدير'],['audit','سجل التدقيق'],['settings','الإعدادات']]]
];
function shell(content) {
  const nav = NAV.map(([g, items]) => '<h3>' + g + '</h3>' + items
    .filter(([v]) => v !== 'settings' && v !== 'transfer' && v !== 'audit' || isManager())
    .filter(([v]) => v !== 'stats' && v !== 'closing' || can('viewReports'))
    .filter(([v]) => v !== 'workers' || can('viewWorkers'))
    .map(([v, label]) => '<button type="button" data-nav="' + v + '" class="' + (view === v ? 'active' : '') + '">' + label + '</button>').join('')
  ).join('');
  $('#app').innerHTML = '<div class="layout"><nav class="side">' + nav + '</nav><section>' + content + '</section></div>';
  document.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => { view = b.dataset.nav; render(); });
}
function monthPicker() {
  const years = []; for (let y = new Date().getFullYear() + 1; y >= new Date().getFullYear() - 6; y--) years.push(y);
  return '<div class="row"><label>السنة <select id="selYear">' + years.map(y =>
    '<option ' + (y === selYear ? 'selected' : '') + '>' + y + '</option>').join('') + '</select></label>' +
    '<label>الشهر <select id="selMonth">' + C.MONTHS.map((m, i) =>
    '<option value="' + (i + 1) + '" ' + (i + 1 === selMonth ? 'selected' : '') + '>' + m + '</option>').join('') + '</select></label></div>';
}
function wireMonthPicker() {
  const y = $('#selYear'), m = $('#selMonth'); if (!y) return;
  y.onchange = () => { selYear = +y.value; render(); };
  m.onchange = () => { selMonth = +m.value; render(); };
}
function partnerRowsHtml(partners) {
  return partners.map((p, i) =>
    '<div class="row" data-partner-row><input data-p-name placeholder="اسم الشريك" value="' + esc(p.name) + '" style="flex:2">' +
    '<input data-p-pct type="number" min="0" max="100" step="0.01" placeholder="النسبة %" value="' + (p.pct ?? '') + '" style="flex:1">' +
    '<button type="button" class="secondary" data-p-archive="' + i + '">' + (p.archived ? 'استعادة' : 'أرشفة') + '</button>' +
    (p.archived ? '<span class="badge">مؤرشف</span>' : '') + '</div>').join('');
}
function readPartnerRows(existing) {
  return [...document.querySelectorAll('[data-partner-row]')].map((row, i) => ({
    id: (existing[i] && existing[i].id) || uid(),
    name: row.querySelector('[data-p-name]').value.trim(),
    pct: row.querySelector('[data-p-pct]').value === '' ? null : Number(row.querySelector('[data-p-pct]').value),
    archived: !!(existing[i] && existing[i].archived)
  })).filter(p => p.name);
}
function validatePartners(partners) {
  const act = partners.filter(p => !p.archived);
  if (!act.length) return 'أضف شريكًا واحدًا على الأقل.';
  if (act.some(p => p.pct === null || isNaN(p.pct))) return 'أدخل نسبة كل شريك فاعل.';
  const total = C.partnersPctTotal(act);
  if (Math.abs(total - 100) > 0.001) return 'مجموع نسب الشركاء الفاعلين الآن ' + total + '٪، ويجب أن يساوي 100٪ قبل الحفظ. عدّل النسب ثم حاول مرة أخرى.';
  return null;
}

function renderSetup() {
  renderHeader();
  const cloudSetup = !!(cloud && session && session.uid);
  $('#app').innerHTML = '<div class="card"><h2>إعداد أول مرة</h2>' +
    '<p>برنامج جديد وفارغ. أدخل بيانات محلك بنفسك؛ ستُحفظ في «الإعدادات» ويمكنك تعديلها منها لاحقًا. ' +
    (cloudSetup ? 'أنت داخل بحساب المدير السحابي، وستُحفظ الإعدادات في قاعدة المزامنة الخاصة بمحلك.</p>'
      : 'الوضع الحالي محلي على هذا الجهاز فقط، والمزامنة تُفعَّل لاحقًا من الإعدادات بعد إنشاء مشروع Firebase الخاص بك.</p>') +
    '<label>اسم المحل<input id="suShop" placeholder="مثال: محل …"></label>' +
    '<label>اسم المدير<input id="suManager" value="' + esc(cloudSetup ? (session.name || '') : '') + '"></label>' +
    (cloudSetup
      ? '<label>بريد المدير<input id="suEmail" type="email" value="' + esc(session.email) + '" readonly></label>'
      : '<label>بريد المدير<input id="suEmail" type="email" autocomplete="off"></label>' +
        pwField('suPass', 'كلمة مرور المدير (8 أحرف على الأقل)')) +
    '<label>العملة<input id="suCurrency" value="ر.س"></label>' +
    '<label>شهر بداية السنة المالية<select id="suFiscal">' + C.MONTHS.map((m,i)=>'<option value="'+(i+1)+'">'+m+'</option>').join('') + '</select></label>' +
    '<h3>الشركاء ونسبهم (المجموع 100٪)</h3><div id="suPartners">' + partnerRowsHtml([{name:'',pct:null},{name:'',pct:null}]) + '</div>' +
    '<div class="row"><button type="button" class="secondary" id="suAddPartner">إضافة شريك</button>' +
    '<button type="button" id="suSave">حفظ وبدء الاستخدام</button></div></div>';
  wireEyes();
  let partners = [{name:'',pct:null},{name:'',pct:null}];
  $('#suAddPartner').onclick = () => { partners = readPartnerRows(partners); partners.push({name:'',pct:null});
    $('#suPartners').innerHTML = partnerRowsHtml(partners); wirePartnerArchive(partners, '#suPartners'); };
  wirePartnerArchive(partners, '#suPartners');
  $('#suSave').onclick = async ev => {
    const btn = ev.target; btn.disabled = true; btn.textContent = 'جارٍ الحفظ…';
    try {
      const shop = $('#suShop').value.trim(), manager = $('#suManager').value.trim(),
            email = $('#suEmail').value.trim().toLowerCase(),
            pass = cloudSetup ? '' : $('#suPass').value;
      partners = readPartnerRows(partners);
      if (!shop || !manager || !email) throw {code:'SETUP-01', msg:'أكمل اسم المحل واسم المدير والبريد.'};
      if (!cloudSetup && pass.length < 8) throw {code:'SETUP-02', msg:'كلمة المرور قصيرة؛ اجعلها 8 أحرف على الأقل.'};
      const perr = validatePartners(partners); if (perr) throw {code:'SETUP-03', msg:perr};
      state.settings = { shopName:shop, managerName:manager, currency:$('#suCurrency').value.trim() || 'ر.س',
        fiscalStartMonth:+$('#suFiscal').value, partners, setupDone:true };
      if (cloudSetup) {
        session.name = manager;
        const me = state.members.find(m => m.uid === session.uid);
        if (me) { me.name = manager;
          await cloud.db.collection('members').doc(session.uid).set(JSON.parse(JSON.stringify(me))); }
      } else {
        const salt = uid();
        state.users = [{ id:uid(), email, name:manager, role:'manager', salt, passHash:await hashPass(pass, salt),
          perms:{addIncome:true,addExpense:true,viewReports:true,viewWorkers:true} }];
        session = { email, name:manager, role:'manager', perms:state.users[0].perms };
      }
      await persistSettings(); await audit('إعداد أول مرة', 'أُنشئ المحل «' + shop + '» وحساب المدير');
      info('تم الإعداد', 'حُفظت بياناتك في الإعدادات. يمكنك تعديل اسم المحل والمدير والشركاء منها في أي وقت.');
      render();
    } catch (e) { errorPopup(e.code || 'SETUP-99', e.msg || 'تعذر الحفظ.', 'راجع الحقول ثم حاول مرة أخرى؛ بياناتك المدخلة محفوظة في الشاشة.'); }
    btn.disabled = false; btn.textContent = 'حفظ وبدء الاستخدام';
  };
}
function wirePartnerArchive(partners, containerSel) {
  document.querySelectorAll(containerSel + ' [data-p-archive]').forEach(b => b.onclick = () => {
    const cur = readPartnerRows(partners); const i = +b.dataset.pArchive;
    const name = cur[i] && cur[i].name ? cur[i].name : 'هذا الشريك';
    confirmNamed((cur[i].archived ? 'استعادة ' : 'أرشفة ') + name,
      cur[i].archived ? 'سيعود «' + name + '» شريكًا فاعلًا وتدخل نسبته في مجموع 100٪.'
        : 'سيُؤرشف «' + name + '» ولن تدخل نسبته في التوزيعات القادمة. التوزيعات المغلقة سابقًا لا تتغير.',
      cur[i].archived ? 'استعادة' : 'أرشفة',
      () => { cur[i].archived = !cur[i].archived; partners.splice(0, partners.length, ...cur);
        document.querySelector(containerSel).innerHTML = partnerRowsHtml(partners); wirePartnerArchive(partners, containerSel); });
  });
}

function renderLogin() {
  renderHeader();
  $('#app').innerHTML = '<div class="card"><h2>تسجيل الدخول</h2>' +
    (effectiveFirebaseConfig() ? '<p>المزامنة مهيأة؛ سجّل دخولك بحسابك السحابي الذي منحه المدير دورًا.</p>'
      : '<p class="muted">محلي فقط — المزامنة غير مفعّلة بعد. الدخول بحسابك على هذا الجهاز.</p>') +
    '<label>البريد<input id="liEmail" type="email" autocomplete="off"></label>' +
    pwField('liPass', 'كلمة المرور') +
    '<div class="row"><button type="button" id="liBtn">دخول</button>' +
    (effectiveFirebaseConfig() ? '<button type="button" class="secondary" id="liSignup">إنشاء حساب جديد</button>' +
      '<button type="button" class="secondary" id="liReset">نسيت كلمة المرور</button>' : '') + '</div></div>';
  wireEyes();
  $('#liBtn').onclick = async ev => {
    const btn = ev.target; btn.disabled = true; btn.textContent = 'جارٍ الدخول…';
    try {
      const email = $('#liEmail').value.trim().toLowerCase(), pass = $('#liPass').value;
      if (effectiveFirebaseConfig()) await cloudLogin(email, pass);
      else {
        const u = state.users.find(x => x.email === email);
        if (!u || await hashPass(pass, u.salt) !== u.passHash)
          throw {code:'AUTH-01', msg:'البريد أو كلمة المرور غير صحيحة.'};
        session = { email:u.email, name:u.name, role:u.role, perms:u.perms };
      }
      render();
    } catch (e) { errorPopup(e.code || 'AUTH-99', e.msg || 'تعذر تسجيل الدخول.', 'تأكد من البريد وكلمة المرور ثم حاول مرة أخرى.'); }
    btn.disabled = false; btn.textContent = 'دخول';
  };
  const sg = $('#liSignup');
  if (sg) sg.onclick = () => { authScreen = 'signup'; render(); };
  const rs = $('#liReset');
  if (rs) rs.onclick = async () => {
    const email = $('#liEmail').value.trim().toLowerCase();
    if (!email) return errorPopup('AUTH-02', 'أدخل بريدك أولًا.', 'اكتب البريد ثم اضغط «نسيت كلمة المرور».');
    try { await initCloud(); await cloud.auth.sendPasswordResetEmail(email);
      info('أُرسل رابط الاستعادة', 'افتح بريدك واتبع الرابط. قد تصل الرسالة في البريد المزعج. ملاحظة: كل طلب جديد يلغي الرابط السابق، فاستخدم أحدث رسالة فقط.');
    } catch (e) { errorPopup('AUTH-03', 'تعذر إرسال رابط الاستعادة.', 'تأكد من البريد والاتصال ثم حاول مرة أخرى.'); }
  };
}

function renderSignup() {
  renderHeader();
  $('#app').innerHTML = '<div class="card"><h2>إنشاء حساب جديد</h2>' +
    '<p>أنشئ حسابك بنفسك ببريدك وكلمة مرورك. إنشاء الحساب لا يمنحك أي دور ولا وصولًا ' +
    'لبيانات المحل؛ بعد الإنشاء تظهر لك شاشة «بانتظار التفعيل» بمعرّفك UID لترسله ' +
    'إلى صاحب المشروع أو المدير ليمنحك الدور.</p>' +
    '<label>البريد<input id="rgEmail" type="email" autocomplete="off"></label>' +
    pwField('rgPass', 'كلمة المرور (8 أحرف على الأقل)') +
    pwField('rgPass2', 'تأكيد كلمة المرور') +
    '<p class="muted">سياسة كلمة المرور: 8 أحرف على الأقل. اكتبها بنفسك هنا فقط، ولا ترسلها لأي أحد.</p>' +
    '<div class="row"><button type="button" id="rgBtn">إنشاء الحساب</button>' +
    '<button type="button" class="secondary" id="rgBack">رجوع إلى تسجيل الدخول</button></div></div>';
  wireEyes();
  $('#rgBack').onclick = () => { authScreen = 'login'; render(); };
  $('#rgBtn').onclick = async ev => {
    const btn = ev.target; btn.disabled = true; btn.textContent = 'جارٍ إنشاء الحساب…';
    try {
      const email = $('#rgEmail').value.trim().toLowerCase(),
            pass = $('#rgPass').value, pass2 = $('#rgPass2').value;
      if (!email) throw {code:'AUTH-22', msg:'أدخل بريدك الإلكتروني.', next:'اكتب بريدًا صحيحًا ثم حاول مرة أخرى.'};
      if (pass.length < 8) throw {code:'AUTH-21', msg:'كلمة المرور ضعيفة؛ اجعلها 8 أحرف على الأقل.', next:'اختر كلمة مرور أطول ثم حاول مرة أخرى.'};
      if (pass !== pass2) throw {code:'AUTH-23', msg:'كلمة المرور وتأكيدها غير متطابقين.', next:'أعد كتابة التأكيد مطابقًا لكلمة المرور ثم حاول مرة أخرى.'};
      await cloudSignup(email, pass);
      authScreen = 'login';
      render();
    } catch (e) { errorPopup(e.code || 'AUTH-29', e.msg || 'تعذر إنشاء الحساب.', e.next || 'راجع البريد وكلمة المرور ثم حاول مرة أخرى.'); }
    btn.disabled = false; btn.textContent = 'إنشاء الحساب';
  };
}

function renderPending() {
  renderHeader();
  const p = pendingActivation || {};
  const reasonText = p.reason === 'archived'
    ? 'عضوية حسابك مؤرشفة، فلا وصول لك إلى بيانات المحل. اطلب من المدير استعادة عضويتك إن كان ذلك مقصودًا.'
    : p.reason === 'bootstrap-missing'
      ? 'إقلاع المدير غير مكتمل بعد: لم يُنشأ مستند system/bootstrap في لوحة Firebase، فلا يُمنح أي حساب دور المدير تلقائيًا.'
      : 'حسابك غير مفعّل بعد، اطلب من المدير منحك الدور.';
  $('#app').innerHTML = '<div class="card"><h2>بانتظار التفعيل</h2>' +
    '<p>' + esc(reasonText) + '</p>' +
    '<p>سجّلنا خروجك، ولم تُحمَّل أي بيانات من المحل.</p>' +
    '<label>بريدك<input id="pendEmail" value="' + esc(p.email || '') + '" readonly></label>' +
    '<label>معرّفك UID — أرسله إلى المدير ليمنحك الدور من «الإعدادات → أعضاء المزامنة»' +
    '<input id="pendUid" value="' + esc(p.uid || '') + '" readonly></label>' +
    '<div class="row"><button type="button" id="pendCopy">نسخ المعرّف UID</button>' +
    '<button type="button" class="secondary" id="pendBack">عودة إلى تسجيل الدخول</button></div></div>';
  $('#pendCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(p.uid || '');
      info('نُسخ المعرّف', 'الصقه في رسالة إلى المدير مع بريدك، وسيمنحك الدور من إعدادات البرنامج.');
    } catch (e) { $('#pendUid').select();
      errorPopup('PEND-01', 'تعذر النسخ التلقائي.', 'حدّد المعرّف الظاهر وانسخه يدويًا ثم أرسله إلى المدير.'); }
  };
  $('#pendBack').onclick = () => { pendingActivation = null; render(); };
}

function renderDashboard() {
  const s = C.monthSummary(state, selYear, selMonth);
  const alerts = C.iqamaAlerts(state, todayISO());
  const hasData = state.income.length || state.expenses.length;
  shell('<div class="card"><h2>لوحة ' + C.MONTHS[selMonth-1] + ' ' + selYear + '</h2>' + monthPicker() +
    (alerts.length ? '<div class="alert"><b>تنبيه إقامات:</b> ' + alerts.map(a =>
      esc(a.worker.name) + ' — ' + (a.days < 0 ? 'منتهية منذ ' + Math.abs(a.days) + ' يوم' : 'تنتهي خلال ' + a.days + ' يوم')).join('؛ ') + '</div>' : '') +
    (hasData ? '<div class="grid">' +
      [['دخل نقدًا', s.incomeCash],['دخل شبكة', s.incomeCard],['دخل غير مصنّف', s.incomeUnclassified],
       ['مجموع دخل الشهر', s.income],['المصروفات الثابتة', s.fixed],['المصاريف المتغيرة', s.variable],
       ['صافي الشهر (ربح/خسارة)', s.net],['موجودات الصندوق', s.cashBox],
       ['المتبقي بعد التوزيع', s.remaining]].map(([k,v]) =>
        '<div class="stat">' + k + '<b>' + fmt(v) + '</b></div>').join('') + '</div>' +
      '<p>حالة توزيع الشهر: <b>' + (s.distributed ? 'تم التوزيع' : 'لم يتم التوزيع') + '</b></p>'
      : '<div class="empty">لا بيانات بعد.<br>ابدأ بإضافة دخل اليوم من «الدخل اليومي»، وضبط الثابتة والعمال، وستظهر الأرقام هنا تلقائيًا. القيم غير المدخلة تظهر «--» ولا تُخترع.</div>') +
    '</div>');
  wireMonthPicker();
}

function renderIncome() {
  const q = (renderIncome.q || '').trim(), type = renderIncome.type || '';
  let items = C.active(state.income).filter(i => C.inMonth(i, selYear, selMonth));
  const monthItems = items.slice();
  if (q) items = items.filter(i => String(i.date).includes(q) || String(i.note || '').includes(q));
  if (type === 'cash') items = items.filter(i => C.incomeParts(i).cash > 0);
  if (type === 'card') items = items.filter(i => C.incomeParts(i).card > 0);
  if (type === 'unclassified') items = items.filter(i => C.incomeParts(i).unclassified > 0);
  items.sort((a,b) => String(a.date).localeCompare(String(b.date)));
  const archived = state.income.filter(i => i.archived && C.inMonth(i, selYear, selMonth));
  const byDay = {};
  monthItems.forEach(i => { const d = +String(i.date).slice(8,10), p = C.incomeParts(i);
    byDay[d] = byDay[d] || {cash:0, card:0, unclassified:0, total:0};
    byDay[d].cash += p.cash; byDay[d].card += p.card; byDay[d].unclassified += p.unclassified; byDay[d].total += p.total; });
  const daysInMonth = new Date(selYear, selMonth, 0).getDate();
  const ms = C.monthSummary(state, selYear, selMonth);
  const ys = C.yearSummary(state, selYear);
  shell('<div class="card"><h2>الدخل اليومي — ' + C.MONTHS[selMonth-1] + ' ' + selYear + '</h2>' + monthPicker() +
    '<p>الشهر: نقدًا <b>' + fmt(ms.incomeCash) + '</b> · شبكة <b>' + fmt(ms.incomeCard) + '</b>' +
    (ms.incomeUnclassified ? ' · غير مصنّف <b>' + fmt(ms.incomeUnclassified) + '</b>' : '') +
    ' · المجموع <b>' + fmt(ms.income) + '</b><br>السنة: نقدًا <b>' + fmt(ys.incomeCash) + '</b> · شبكة <b>' + fmt(ys.incomeCard) + '</b>' +
    (ys.incomeUnclassified ? ' · غير مصنّف <b>' + fmt(ys.incomeUnclassified) + '</b>' : '') +
    ' · المجموع <b>' + fmt(ys.income) + '</b></p>' +
    '<div class="cal">' + Array.from({length:daysInMonth}, (_,i) => i+1).map(d => {
      const p = byDay[d];
      return '<button type="button" class="day' + (p ? ' has' : '') + '" data-day="' + d + '"><b>' + d + '</b>' +
        (p ? '<span>نقدًا ' + fmt(p.cash) + '</span><span>شبكة ' + fmt(p.card) + '</span>' +
          (p.unclassified ? '<span>غير مصنّف ' + fmt(p.unclassified) + '</span>' : '') +
          '<span class="day-total">المجموع ' + fmt(p.total) + '</span>' : '--') + '</button>'; }).join('') + '</div>' +
    (can('addIncome') ? '<h3>إضافة دخل</h3><label>التاريخ<input id="incDate" type="date" value="' + todayISO() + '"></label>' +
      '<label>نقدًا<input id="incCash" type="number" min="0" step="0.01" placeholder="0"></label>' +
      '<label>شبكة (مدى/بطاقات)<input id="incCard" type="number" min="0" step="0.01" placeholder="0"></label>' +
      '<label>المجموع (يُحسب تلقائيًا)<input id="incTotal" type="text" readonly value="--"></label>' +
      '<label>ملاحظة (اختياري)<input id="incNote"></label>' +
      '<div class="row"><button type="button" id="incAdd">إضافة الدخل</button></div>' : '<p class="muted">صلاحيتك للعرض فقط في الدخل.</p>') +
    '<h3>سجل الشهر</h3>' +
    '<div class="row"><input id="incSearch" placeholder="بحث بالتاريخ أو الملاحظة" value="' + esc(q) + '" style="flex:2">' +
    '<select id="incType" style="flex:1"><option value="">كل الأنواع</option>' +
    '<option value="cash"' + (type==='cash'?' selected':'') + '>فيه نقدًا</option>' +
    '<option value="card"' + (type==='card'?' selected':'') + '>فيه شبكة</option>' +
    '<option value="unclassified"' + (type==='unclassified'?' selected':'') + '>غير مصنّف</option></select>' +
    '<button type="button" class="secondary" id="incFilter">تصفية</button></div>' +
    (items.length ? '<div class="table-wrap"><table><tr><th>التاريخ</th><th>نقدًا</th><th>شبكة</th><th>غير مصنّف</th><th>المجموع</th><th>ملاحظة</th><th>إجراء</th></tr>' +
      items.map(i => { const p = C.incomeParts(i);
        return '<tr><td>' + esc(i.date) + '</td><td>' + fmt(p.cash) + '</td><td>' + fmt(p.card) + '</td><td>' +
        (p.unclassified ? fmt(p.unclassified) : '--') + '</td><td><b>' + fmt(p.total) + '</b></td><td>' + esc(i.note||'--') + '</td>' +
        '<td>' + (can('addIncome') ? '<button type="button" class="secondary" data-inc-edit="' + i.id + '">تعديل</button> ' +
        '<button type="button" class="secondary" data-inc-arch="' + i.id + '">أرشفة</button>' : '--') + '</td></tr>'; }).join('') + '</table></div>'
      : '<div class="empty">لا دخل مطابق في هذا الشهر.</div>') +
    (archived.length ? '<h3>المؤرشف</h3>' + archived.map(i =>
      '<p>' + esc(i.date) + ' — ' + incomeBreakdown(i) + ' <button type="button" class="secondary" data-inc-restore="' + i.id + '">استعادة</button></p>').join('') : '') +
    '</div>');
  wireMonthPicker();
  const wireTotal = (cashId, cardId, totalId) => {
    const update = () => { const v = C.validateIncome(document.getElementById(cashId).value, document.getElementById(cardId).value);
      document.getElementById(totalId).value = v.ok ? fmt(v.total) : '--'; };
    document.getElementById(cashId).oninput = update;
    document.getElementById(cardId).oninput = update; update();
  };
  if (can('addIncome')) wireTotal('incCash', 'incCard', 'incTotal');
  $('#incFilter').onclick = () => { renderIncome.q = $('#incSearch').value; renderIncome.type = $('#incType').value; render(); };
  document.querySelectorAll('[data-day]').forEach(b => b.onclick = () => {
    const d = selYear + '-' + String(selMonth).padStart(2,'0') + '-' + String(b.dataset.day).padStart(2,'0');
    const el = $('#incDate');
    if (el) { el.value = d; $('#incCash').focus(); }
    else { const p = byDay[b.dataset.day];
      info('دخل ' + d, p ? 'نقدًا ' + fmt(p.cash) + '، شبكة ' + fmt(p.card) +
        (p.unclassified ? '، غير مصنّف ' + fmt(p.unclassified) : '') + '، المجموع ' + fmt(p.total) + '.'
        : 'لا دخل مسجل في هذا اليوم.'); }
  });
  const add = $('#incAdd');
  if (add) add.onclick = async () => {
    const date = $('#incDate').value;
    const v = C.validateIncome($('#incCash').value, $('#incCard').value);
    if (!date) return errorPopup('INC-01', 'أدخل تاريخ الدخل.', 'اختر التاريخ ثم اضغط «إضافة الدخل».');
    if (!v.ok) return errorPopup(v.code, v.msg, 'يكفي مبلغ في نقدًا أو شبكة أو كليهما، والمجموع يُحسب تلقائيًا.');
    const item = { id:uid(), date, cash:v.cash, card:v.card, unclassified:0, amount:v.total,
      note:$('#incNote').value.trim(), archived:false, createdBy:session.email, createdAt:new Date().toISOString() };
    state.income.push(item); await persist('income', item);
    await audit('إضافة دخل', date + ' — ' + incomeBreakdown(item)); render();
  };
  document.querySelectorAll('[data-inc-arch]').forEach(b => b.onclick = () => {
    const i = state.income.find(x => x.id === b.dataset.incArch);
    confirmNamed('أرشفة دخل ' + i.date, 'سيُؤرشف دخل ' + i.date + ' (' + incomeBreakdown(i) + ') ويخرج من المجاميع، ويمكن استعادته.', 'أرشفة',
      async () => { i.archived = true; await persist('income', i); await audit('أرشفة دخل', i.date); render(); });
  });
  document.querySelectorAll('[data-inc-restore]').forEach(b => b.onclick = async () => {
    const i = state.income.find(x => x.id === b.dataset.incRestore); i.archived = false;
    await persist('income', i); await audit('استعادة دخل', i.date); render();
  });
  document.querySelectorAll('[data-inc-edit]').forEach(b => b.onclick = () => {
    const i = state.income.find(x => x.id === b.dataset.incEdit);
    const p = C.incomeParts(i), legacy = p.unclassified > 0 && !p.classified;
    showModal('تعديل دخل ' + i.date,
      (legacy ? '<p class="alert">هذا قيد قديم غير مصنّف بمبلغ <b>' + fmt(p.unclassified) +
        '</b>. وزّعه بين نقدًا وشبكة بحيث يساوي مجموعهما المبلغ نفسه.</p>' : '') +
      '<label>التاريخ<input id="eIncDate" type="date" value="' + esc(i.date) + '"></label>' +
      '<label>نقدًا<input id="eIncCash" type="number" min="0" step="0.01" value="' + (legacy ? '' : p.cash) + '" placeholder="0"></label>' +
      '<label>شبكة (مدى/بطاقات)<input id="eIncCard" type="number" min="0" step="0.01" value="' + (legacy ? '' : p.card) + '" placeholder="0"></label>' +
      '<label>المجموع (يُحسب تلقائيًا)<input id="eIncTotal" type="text" readonly value="--"></label>' +
      '<label>ملاحظة<input id="eIncNote" value="' + esc(i.note||'') + '"></label>',
      [{label:'إلغاء', cls:'secondary'}, {label:'حفظ التعديل', onClick: async () => {
        const v = C.validateIncome($('#eIncCash').value, $('#eIncCard').value);
        if (!$('#eIncDate').value) { errorPopup('INC-02','أدخل تاريخ الدخل.'); return false; }
        if (!v.ok) { errorPopup(v.code, v.msg, 'يكفي مبلغ في نقدًا أو شبكة أو كليهما.'); return false; }
        if (legacy && Math.abs(v.total - p.unclassified) > 0.005) {
          errorPopup('INC-05', 'مجموع نقدًا وشبكة يجب أن يساوي المبلغ غير المصنّف ' + fmt(p.unclassified) + '.',
            'عدّل الحقلين حتى يساوي مجموعهما المبلغ القديم، أو أرشف القيد وأضف قيدًا جديدًا إن كان المبلغ نفسه خطأ.');
          return false;
        }
        i.date = $('#eIncDate').value; i.cash = v.cash; i.card = v.card; i.unclassified = 0;
        i.amount = v.total; i.note = $('#eIncNote').value.trim();
        await persist('income', i); await audit('تعديل دخل', i.date + ' — ' + incomeBreakdown(i)); render();
      }}]);
    wireTotal('eIncCash', 'eIncCard', 'eIncTotal');
  });
}

function renderExpenses() {
  const q = (renderExpenses.q || '').trim(), cat = renderExpenses.cat || '';
  let items = C.active(state.expenses).filter(e => C.inMonth(e, selYear, selMonth));
  const cats = [...new Set(state.expenses.map(e => e.category).filter(Boolean))];
  if (q) items = items.filter(e => e.desc.includes(q));
  if (cat) items = items.filter(e => e.category === cat);
  items.sort((a,b) => String(a.date||'').localeCompare(String(b.date||'')));
  const total = C.active(state.expenses).filter(e => C.inMonth(e, selYear, selMonth)).reduce((s,e)=>s+C.num(e.amount),0);
  shell('<div class="card"><h2>المصاريف اليومية — ' + C.MONTHS[selMonth-1] + ' ' + selYear + '</h2>' + monthPicker() +
    '<p>مجموع الشهر: <b>' + fmt(total) + '</b></p>' +
    '<div class="row"><input id="expSearch" placeholder="بحث في البيان" value="' + esc(q) + '" style="flex:2">' +
    '<select id="expCat" style="flex:1"><option value="">كل التصنيفات</option>' +
    cats.map(c => '<option ' + (c===cat?'selected':'') + '>' + esc(c) + '</option>').join('') + '</select>' +
    '<button type="button" class="secondary" id="expFilter">تصفية</button></div>' +
    (can('addExpense') ? '<h3>إضافة مصروف</h3><label>التاريخ<input id="expDate" type="date" value="' + todayISO() + '"></label>' +
      '<label>البيان<input id="expDesc"></label><label>المبلغ<input id="expAmount" type="number" min="0" step="0.01"></label>' +
      '<label>التصنيف<input id="expCategory" placeholder="مثال: مشتريات، صيانة، نقل"></label>' +
      '<div class="row"><button type="button" id="expAdd">إضافة المصروف</button></div>' : '<p class="muted">صلاحيتك للعرض فقط في المصاريف.</p>') +
    '<h3>سجل الشهر</h3>' + (items.length ? '<div class="table-wrap"><table><tr><th>التاريخ</th><th>البيان</th><th>التصنيف</th><th>المبلغ</th><th>إجراء</th></tr>' +
      items.map(e => '<tr><td>' + esc(e.date || (C.MONTHS[e.month-1] + ' (بلا يوم)')) + '</td><td>' + esc(e.desc) + '</td><td>' +
        esc(e.category||'--') + '</td><td>' + fmt(e.amount) + '</td><td>' +
        (can('addExpense') ? '<button type="button" class="secondary" data-exp-arch="' + e.id + '">أرشفة</button>' : '--') + '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">لا مصاريف مطابقة في هذا الشهر.</div>') + '</div>');
  wireMonthPicker();
  $('#expFilter').onclick = () => { renderExpenses.q = $('#expSearch').value; renderExpenses.cat = $('#expCat').value; render(); };
  const add = $('#expAdd');
  if (add) add.onclick = async () => {
    const date = $('#expDate').value, desc = $('#expDesc').value.trim(), amount = Number($('#expAmount').value);
    if (!date || !desc || !(amount > 0)) return errorPopup('EXP-01', 'أكمل التاريخ والبيان ومبلغًا أكبر من صفر.', 'راجع الحقول ثم اضغط «إضافة المصروف».');
    const item = { id:uid(), date, desc, amount, category:$('#expCategory').value.trim(), archived:false, createdBy:session.email, createdAt:new Date().toISOString() };
    state.expenses.push(item); await persist('expenses', item); await audit('إضافة مصروف', desc + ' — ' + fmt(amount)); render();
  };
  document.querySelectorAll('[data-exp-arch]').forEach(b => b.onclick = () => {
    const e = state.expenses.find(x => x.id === b.dataset.expArch);
    confirmNamed('أرشفة مصروف «' + e.desc + '»', 'سيُؤرشف المصروف بمبلغ ' + fmt(e.amount) + ' ويخرج من المجاميع، ويمكن استعادته من النسخة الاحتياطية.', 'أرشفة',
      async () => { e.archived = true; await persist('expenses', e); await audit('أرشفة مصروف', e.desc); render(); });
  });
}

function renderFixed() {
  const rows = state.fixed;
  const annual = C.fixedShopAnnual(state);
  shell('<div class="card"><h2>المصاريف الثابتة للمحل</h2>' +
    '<p>أدخل المبلغ <b>السنوي</b> مرة واحدة، ويشتق البرنامج الشهري (÷12) واليومي (÷30). البنود بلا مبلغ تظهر «--» ولا تدخل الحساب.</p>' +
    '<div class="table-wrap"><table><tr><th>البند</th><th>سنوي</th><th>شهري</th><th>يومي</th><th>إجراء</th></tr>' +
    rows.map(f => '<tr><td>' + esc(f.name) + (f.archived ? ' <span class="badge">مؤرشف</span>' : '') + '</td>' +
      '<td>' + (isManager() && !f.archived ? '<input type="number" min="0" step="0.01" data-fixed-annual="' + f.id + '" value="' + (f.annual ?? '') + '" placeholder="--">' : fmt(f.annual)) + '</td>' +
      '<td>' + (f.annual == null ? '--' : fmt(f.annual/12)) + '</td><td>' + (f.annual == null ? '--' : fmt(f.annual/360)) + '</td>' +
      '<td>' + (isManager() ? '<button type="button" class="secondary" data-fixed-arch="' + f.id + '">' + (f.archived ? 'استعادة' : 'أرشفة') + '</button>' : '--') + '</td></tr>').join('') +
    '<tr><th>المجموع الفاعل</th><th>' + fmt(annual) + '</th><th>' + fmt(annual/12) + '</th><th>' + fmt(annual/360) + '</th><th></th></tr></table></div>' +
    (isManager() ? '<div class="row"><input id="newFixedName" placeholder="اسم بند جديد" style="flex:2">' +
      '<button type="button" class="secondary" id="addFixed">إضافة بند</button>' +
      '<button type="button" id="saveFixed">حفظ المبالغ</button></div>'
      : '<p class="muted">تعديل الثابتة للمدير فقط.</p>') + '</div>');
  if (!isManager()) return;
  $('#addFixed').onclick = async () => {
    const name = $('#newFixedName').value.trim();
    if (!name) return errorPopup('FIX-01', 'اكتب اسم البند أولًا.');
    const item = { id:uid(), name, annual:null, archived:false };
    state.fixed.push(item); await persist('fixed', item); await audit('إضافة بند ثابت', name); render();
  };
  $('#saveFixed').onclick = async ev => {
    const btn = ev.target; btn.disabled = true; btn.textContent = 'جارٍ الحفظ…';
    for (const input of document.querySelectorAll('[data-fixed-annual]')) {
      const f = state.fixed.find(x => x.id === input.dataset.fixedAnnual);
      f.annual = input.value === '' ? null : Number(input.value);
      await persist('fixed', f);
    }
    await audit('حفظ المصاريف الثابتة', 'المجموع السنوي ' + fmt(C.fixedShopAnnual(state)));
    info('حُفظت الثابتة', 'المجموع الشهري للمحل الآن ' + fmt(C.fixedShopAnnual(state)/12) + '، وينعكس على الإغلاق الشهري فورًا.');
    render();
  };
  document.querySelectorAll('[data-fixed-arch]').forEach(b => b.onclick = () => {
    const f = state.fixed.find(x => x.id === b.dataset.fixedArch);
    confirmNamed((f.archived ? 'استعادة بند «' : 'أرشفة بند «') + f.name + '»',
      f.archived ? 'سيعود البند فاعلًا ويدخل مبلغه في الحساب.' : 'سيُؤرشف البند ويخرج مبلغه من الحساب، ويمكن استعادته.',
      f.archived ? 'استعادة' : 'أرشفة',
      async () => { f.archived = !f.archived; await persist('fixed', f); await audit((f.archived?'أرشفة':'استعادة') + ' بند ثابت', f.name); render(); });
  });
}

function renderWorkers() {
  const annual = C.workersAnnual(state);
  shell('<div class="card"><h2>العمال وتكاليفهم</h2>' +
    '<p>مجموع تكاليف العمال الفاعلين: سنوي <b>' + fmt(annual) + '</b> · شهري <b>' + fmt(annual/12) + '</b> · يومي <b>' + fmt(annual/360) + '</b>. ' +
    'تنبيه انتهاء الإقامة يظهر قبل 30 يومًا.</p>' +
    (state.workers.length ? '<div class="table-wrap"><table><tr><th>العامل</th><th>الراتب الشهري</th><th>الجنسية</th><th>رقم الإقامة</th><th>انتهاء الإقامة</th><th>تكلفته السنوية</th><th>إجراء</th></tr>' +
      state.workers.map(w => '<tr><td>' + esc(w.name) + (w.archived ? ' <span class="badge">مؤرشف</span>' : '') + '</td><td>' + fmt(w.salary) + '</td><td>' +
        esc(w.nationality || '--') + '</td><td>' + esc(w.iqama || '--') + '</td><td>' + esc(w.iqamaExpiry || '--') + '</td><td>' +
        fmt(C.workerAnnual(w)) + '</td><td>' + (isManager()
          ? '<button type="button" class="secondary" data-worker-edit="' + w.id + '">تعديل</button> ' +
            '<button type="button" class="secondary" data-worker-arch="' + w.id + '">' + (w.archived ? 'استعادة' : 'أرشفة') + '</button>' : '--') +
        '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">لا عمال مسجلين بعد.' + (isManager() ? ' أضف أول عامل من النموذج التالي.' : '') + '</div>') +
    (isManager() ? '<h3>إضافة عامل</h3>' + workerFormHtml(null) +
      '<div class="row"><button type="button" id="addWorker">إضافة العامل</button></div>'
      : '<p class="muted">إضافة العمال وتعديلهم للمدير فقط.</p>') + '</div>');
  if (!isManager()) return;
  $('#addWorker').onclick = async () => {
    const w = readWorkerForm(null);
    if (!w.name) return errorPopup('WRK-01', 'اكتب اسم العامل أولًا.');
    state.workers.push(w); await persist('workers', w); await audit('إضافة عامل', w.name); render();
  };
  document.querySelectorAll('[data-worker-arch]').forEach(b => b.onclick = () => {
    const w = state.workers.find(x => x.id === b.dataset.workerArch);
    confirmNamed((w.archived ? 'استعادة العامل ' : 'أرشفة العامل ') + w.name,
      w.archived ? 'سيعود العامل فاعلًا وتدخل تكاليفه في الحساب.' : 'سيُؤرشف العامل وتخرج تكاليفه من الحساب، ويمكن استعادته.',
      w.archived ? 'استعادة' : 'أرشفة',
      async () => { w.archived = !w.archived; await persist('workers', w); await audit((w.archived?'أرشفة':'استعادة') + ' عامل', w.name); render(); });
  });
  document.querySelectorAll('[data-worker-edit]').forEach(b => b.onclick = () => {
    const w = state.workers.find(x => x.id === b.dataset.workerEdit);
    showModal('تعديل العامل ' + w.name, workerFormHtml(w, 'e'),
      [{label:'إلغاء', cls:'secondary'}, {label:'حفظ التعديل', onClick: async () => {
        const upd = readWorkerForm(w, 'e');
        if (!upd.name) { errorPopup('WRK-02', 'اسم العامل لا يكون فارغًا.'); return false; }
        Object.assign(w, upd); await persist('workers', w); await audit('تعديل عامل', w.name); render();
      }}]);
  });
}
function workerFormHtml(w, prefix) {
  const p = prefix || '';
  const val = k => w ? esc(w[k] ?? '') : '';
  return '<label>اسم العامل<input id="' + p + 'wName" value="' + val('name') + '"></label>' +
    '<label>الراتب الشهري<input id="' + p + 'wSalary" type="number" min="0" step="0.01" value="' + val('salary') + '"></label>' +
    '<label>الجنسية<input id="' + p + 'wNat" value="' + val('nationality') + '"></label>' +
    '<label>رقم الإقامة<input id="' + p + 'wIqama" value="' + val('iqama') + '"></label>' +
    '<label>تاريخ انتهاء الإقامة<input id="' + p + 'wExpiry" type="date" value="' + val('iqamaExpiry') + '"></label>' +
    '<h4>بنود التكلفة السنوية (اترك غير المعروف فارغًا)</h4>' +
    C.WORKER_COSTS.map(([k,label]) => '<label>' + label + ' — سنوي<input id="' + p + 'wc_' + k +
      '" type="number" min="0" step="0.01" value="' + (w && w.costs && w.costs[k] != null ? w.costs[k] : '') + '" placeholder="--"></label>').join('');
}
function readWorkerForm(existing, prefix) {
  const p = prefix || '';
  const costs = {};
  C.WORKER_COSTS.forEach(([k]) => { const v = document.getElementById(p + 'wc_' + k).value;
    if (v !== '') costs[k] = Number(v); });
  const salary = document.getElementById(p + 'wSalary').value;
  if (salary !== '' && costs.salary == null) costs.salary = Number(salary) * 12;
  return { id: existing ? existing.id : uid(), archived: existing ? !!existing.archived : false,
    name: document.getElementById(p + 'wName').value.trim(),
    salary: salary === '' ? null : Number(salary),
    nationality: document.getElementById(p + 'wNat').value.trim(),
    iqama: document.getElementById(p + 'wIqama').value.trim(),
    iqamaExpiry: document.getElementById(p + 'wExpiry').value, costs };
}

function renderClosing() {
  const s = C.monthSummary(state, selYear, selMonth);
  const partners = state.settings.partners.filter(p => !p.archived);
  const shares = C.sharesFor({settings:{partners}}, s.net);
  const history = state.distributions.slice().sort((a,b) => (b.year-a.year) || (b.month-a.month));
  shell('<div class="card"><h2>الإغلاق الشهري والتوزيع — ' + C.MONTHS[selMonth-1] + ' ' + selYear + '</h2>' + monthPicker() +
    '<div class="grid">' + [['دخل نقدًا',s.incomeCash],['دخل شبكة',s.incomeCard],['دخل غير مصنّف',s.incomeUnclassified],
      ['مجموع الدخل',s.income],['الثابتة (محل+عمال)',s.fixed],['المتغيرة',s.variable],['الصافي',s.net]]
      .map(([k,v]) => '<div class="stat">' + k + '<b>' + fmt(v) + '</b></div>').join('') + '</div>' +
    '<h3>حصص الشركاء من الإعدادات</h3>' +
    (partners.length ? '<div class="table-wrap"><table><tr><th>الشريك</th><th>النسبة</th><th>الحصة من الصافي</th></tr>' +
      shares.map(sh => '<tr><td>' + esc(sh.name) + '</td><td>' + sh.pct + '٪</td><td>' + fmt(sh.amount) + '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">لا شركاء فاعلين. أضفهم من «الإعدادات».</div>') +
    '<p>الحالة: <b>' + (s.distributed ? 'تم التوزيع' : 'لم يتم التوزيع') + '</b> · المتبقي: <b>' + fmt(s.remaining) + '</b></p>' +
    (isManager() ? '<div class="row">' +
      (s.distributed ? '' : '<button type="button" id="markDist">تسجيل «تم التوزيع» وإغلاق الشهر</button>') +
      '</div><p class="muted">عند الإغلاق تُحفظ لقطة الأسماء والنسب والمبالغ وقتها، ولا تتغير لاحقًا بتعديل الإعدادات.</p>'
      : '<p class="muted">تسجيل التوزيع للمدير فقط.</p>') +
    '<h3>سجل التوزيعات</h3>' +
    (history.length ? '<div class="table-wrap"><table><tr><th>الشهر</th><th>الصافي</th><th>الحصص (لقطة الإغلاق)</th><th>الحالة</th><th>إجراء</th></tr>' +
      history.map(d => '<tr><td>' + C.MONTHS[d.month-1] + ' ' + d.year + (d.archived ? ' <span class="badge">مؤرشف</span>' : '') + '</td><td>' + fmt(d.net) + '</td><td>' +
        d.shares.map(sh => esc(sh.name) + ' ' + sh.pct + '٪ = ' + fmt(sh.amount)).join('؛ ') + '</td><td>' +
        (d.status === 'distributed' ? 'تم التوزيع' : 'لم يتم') + '</td><td>' +
        (isManager() ? '<button type="button" class="secondary" data-dist-arch="' + d.id + '">' + (d.archived ? 'استعادة' : 'أرشفة') + '</button>' : '--') +
        '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">لا توزيعات مغلقة بعد.</div>') + '</div>');
  wireMonthPicker();
  const mark = $('#markDist');
  if (mark) mark.onclick = () => {
    if (!partners.length) return errorPopup('DST-01', 'لا شركاء فاعلين.', 'أضف الشركاء ونسبهم من «الإعدادات» أولًا.');
    confirmNamed('إغلاق ' + C.MONTHS[selMonth-1] + ' ' + selYear + ' وتسجيل التوزيع',
      'سيُغلق الشهر بصافٍ ' + fmt(s.net) + ' وتُحفظ حصص الشركاء بلقطة أسمائهم ونسبهم الحالية. تعديل الإعدادات لاحقًا لن يغيّر هذا السجل.',
      'إغلاق وتسجيل التوزيع', async () => {
        const rec = { id:uid(), year:selYear, month:selMonth, net:s.net, shares, status:'distributed',
          archived:false, createdAt:new Date().toISOString(), createdBy:session.email };
        state.distributions.push(rec); await persist('distributions', rec);
        await audit('إغلاق وتوزيع', C.MONTHS[selMonth-1] + ' ' + selYear + ' — ' + fmt(s.net)); render();
      });
  };
  document.querySelectorAll('[data-dist-arch]').forEach(b => b.onclick = () => {
    const d = state.distributions.find(x => x.id === b.dataset.distArch);
    confirmNamed((d.archived ? 'استعادة' : 'أرشفة') + ' توزيع ' + C.MONTHS[d.month-1] + ' ' + d.year,
      d.archived ? 'سيعود السجل فاعلًا وتُحتسب حالة الشهر موزعة.' : 'سيُؤرشف السجل ويظهر الشهر غير موزع، ويمكن استعادته. لا يُحذف أبدًا.',
      d.archived ? 'استعادة' : 'أرشفة',
      async () => { d.archived = !d.archived; await persist('distributions', d);
        await audit((d.archived?'أرشفة':'استعادة') + ' توزيع', C.MONTHS[d.month-1] + ' ' + d.year); render(); });
  });
}

function renderStats() {
  const y = C.yearSummary(state, selYear);
  const prev = C.yearSummary(state, selYear - 1);
  const max = Math.max(1, ...y.rows.map(r => Math.abs(r.net)));
  const bars = y.rows.map((r,i) => {
    const h = Math.round(Math.abs(r.net) / max * 120);
    return '<g><rect x="' + (i*52+8) + '" y="' + (140-h) + '" width="36" height="' + h + '" rx="6" fill="' +
      (r.net >= 0 ? 'var(--accent)' : 'var(--warn)') + '"></rect>' +
      '<text x="' + (i*52+26) + '" y="158" text-anchor="middle" font-size="12">' + C.MONTHS[i].slice(0,4) + '</text></g>';
  }).join('');
  shell('<div class="card"><h2>إحصاءات ' + selYear + '</h2>' + monthPicker() +
    '<div class="grid">' + [['دخل السنة نقدًا',y.incomeCash],['دخل السنة شبكة',y.incomeCard],
      ['دخل السنة غير مصنّف',y.incomeUnclassified],['مجموع دخل السنة',y.income],
      ['مصروفات السنة',y.totalExpenses],['صافي السنة',y.net],
      ['صافي السنة السابقة',prev.net]].map(([k,v]) => '<div class="stat">' + k + '<b>' + fmt(v) + '</b></div>').join('') + '</div>' +
    '<h3>صافي الأشهر</h3><div class="table-wrap"><svg viewBox="0 0 640 170" width="100%" role="img" aria-label="رسم صافي الأشهر">' + bars + '</svg></div>' +
    '<div class="table-wrap"><table><tr><th>الشهر</th><th>نقدًا</th><th>شبكة</th><th>غير مصنّف</th><th>مجموع الدخل</th><th>الثابتة</th><th>المتغيرة</th><th>الصافي</th><th>التوزيع</th></tr>' +
    y.rows.map(r => '<tr><td>' + C.MONTHS[r.month-1] + '</td><td>' + fmt(r.incomeCash) + '</td><td>' + fmt(r.incomeCard) + '</td><td>' +
      (r.incomeUnclassified ? fmt(r.incomeUnclassified) : '--') + '</td><td>' + fmt(r.income) + '</td><td>' + fmt(r.fixed) + '</td><td>' +
      fmt(r.variable) + '</td><td>' + fmt(r.net) + '</td><td>' + (r.distributed ? 'تم' : 'لم يتم') + '</td></tr>').join('') +
    '</table></div></div>');
  wireMonthPicker();
}

function download(name, blob) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function renderTransfer() {
  shell('<div class="card"><h2>الاستيراد والتصدير والنسخ الاحتياطي</h2>' +
    '<h3>استيراد Excel (اختياري)</h3>' +
    '<p>لنقل بياناتك من ملف إكسل ببنية مشابهة (أوراق: الدخل اليومي، المصاريف اليومية، المصاريف الثابتة، مصاريف العمال). ' +
    'يُقرأ الملف في متصفحك فقط ولا يُرفع لأي خادم. إن وُجد عمودا «نقدًا» و«شبكة» قُرئا، وإن وُجد مبلغ واحد حُفظ غير مصنّف. سترى معاينة بالأعداد والمجاميع قبل أي حفظ.</p>' +
    '<label>سنة البيانات المستوردة<input id="impYear" type="number" value="' + selYear + '"></label>' +
    '<label>اختر ملف Excel<input id="impFile" type="file" accept=".xlsx,.xls"></label>' +
    '<div class="row"><button type="button" id="impPreviewBtn">معاينة الاستيراد</button></div>' +
    '<div id="impPreview"></div>' +
    '<h3>التصدير</h3><div class="row">' +
    '<button type="button" class="secondary" id="expXlsx">تصدير Excel</button>' +
    '<button type="button" class="secondary" id="expCsv">تصدير CSV (الدخل والمصاريف)</button>' +
    '<button type="button" class="secondary" id="expJson">نسخة احتياطية JSON</button></div>' +
    '<h3>استعادة نسخة احتياطية</h3>' +
    '<label>اختر ملف النسخة<input id="restoreFile" type="file" accept=".json"></label>' +
    '<div class="row"><button type="button" class="danger" id="restoreBtn">استعادة النسخة</button></div>' +
    '<p class="muted">الاستعادة تستبدل البيانات الحالية على هذا الجهاز؛ ستُطلب منك الموافقة باسم الأثر قبل التنفيذ.</p></div>');
  $('#impPreviewBtn').onclick = async ev => {
    const btn = ev.target, file = $('#impFile').files[0];
    if (!file) return errorPopup('IMP-01', 'اختر ملف Excel أولًا.');
    if (!window.XLSX) return errorPopup('IMP-02', 'مكتبة قراءة Excel لم تُحمَّل.', 'تحقق من الاتصال بالإنترنت ثم أعد تحميل الصفحة.');
    btn.disabled = true; btn.textContent = 'جارٍ قراءة الملف…';
    try {
      const wb = XLSX.read(await file.arrayBuffer(), {type:'array'});
      const sheets = {};
      wb.SheetNames.forEach(n => sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], {header:1, raw:true, defval:null}));
      importPreview = C.parseWorkbook(sheets, +$('#impYear').value || selYear);
      const p = importPreview;
      $('#impPreview').innerHTML = '<div class="ok"><b>معاينة قبل الحفظ</b> — لم يُحفظ شيء بعد.<br>' +
        'دخل يومي: ' + p.counts.income + ' قيدًا — نقدًا ' + fmt(p.totals.incomeCash) + '، شبكة ' + fmt(p.totals.incomeCard) +
        (p.totals.incomeUnclassified ? '، غير مصنّف ' + fmt(p.totals.incomeUnclassified) + ' (مبلغ واحد بلا عمودي نقد/شبكة، يوزَّع لاحقًا من تعديل القيد)' : '') +
        '، المجموع ' + fmt(p.totals.income) + '<br>' +
        'مصاريف يومية: ' + p.counts.expenses + ' قيدًا بمجموع ' + fmt(p.totals.expenses) + ' (تُحفظ ضمن شهرها دون اختراع يوم)<br>' +
        'بنود ثابتة: ' + p.counts.fixed + ' بمجموع سنوي ' + fmt(p.totals.fixedAnnual) + '<br>' +
        'عمال: ' + p.counts.workers + ' بمجموع سنوي ' + fmt(p.totals.workersAnnual) + '<br>' +
        'الثابتة الشهرية الكلية المشتقة: ' + fmt(p.totals.fixedMonthly) + ' · الصافي التقديري للسنة: ' + fmt(p.totals.net) + '</div>' +
        '<div class="row"><button type="button" id="impConfirm">تأكيد الاستيراد والحفظ</button>' +
        '<button type="button" class="secondary" id="impCancel">إلغاء</button></div>';
      $('#impCancel').onclick = () => { importPreview = null; $('#impPreview').innerHTML = ''; info('أُلغي الاستيراد', 'لم يُحفظ أي شيء.'); };
      $('#impConfirm').onclick = async () => {
        const year = +$('#impYear').value || selYear;
        const add = async (coll, items) => { for (const it of items) { it.id = uid(); it.archived = false;
          it.createdBy = session.email; it.createdAt = new Date().toISOString(); state[coll].push(it); await persist(coll, it); } };
        await add('income', p.income); await add('expenses', p.expenses);
        await add('fixed', p.fixed); await add('workers', p.workers);
        await audit('استيراد Excel', 'سنة ' + year + ' — دخل ' + p.counts.income + '، مصاريف ' + p.counts.expenses);
        importPreview = null;
        showModal('اكتمل الاستيراد', '<p>حُفظت البيانات المستوردة لسنة ' + year + '. راجعها في «الدخل اليومي» و«المصاريف اليومية» و«العمال».</p>',
          [{label:'عرض لوحة الشهر', onClick:() => { view = 'dashboard'; selYear = year; render(); }}]);
      };
    } catch (e) { errorPopup('IMP-03', 'تعذرت قراءة الملف.', 'تأكد أنه ملف Excel صالح وبالبنية المتوقعة ثم حاول مرة أخرى.'); }
    btn.disabled = false; btn.textContent = 'معاينة الاستيراد';
  };
  $('#expXlsx').onclick = () => {
    if (!window.XLSX) return errorPopup('EXP-01', 'مكتبة Excel لم تُحمَّل.', 'تحقق من الاتصال ثم أعد تحميل الصفحة.');
    const wb = XLSX.utils.book_new();
    const addSheet = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
    addSheet('الدخل اليومي', [['التاريخ','نقدًا','شبكة','غير مصنّف','المجموع','ملاحظة'],
      ...C.active(state.income).map(i => { const p = C.incomeParts(i);
        return [i.date, p.cash, p.card, p.unclassified, p.total, i.note||'']; })]);
    addSheet('المصاريف اليومية', [['التاريخ','البيان','التصنيف','المبلغ'],
      ...C.active(state.expenses).map(e => [e.date || (e.year+'-'+e.month), e.desc, e.category||'', e.amount])]);
    addSheet('المصاريف الثابتة', [['البند','سنوي','شهري','يومي'],
      ...C.active(state.fixed).map(f => [f.name, f.annual ?? '', f.annual==null?'':f.annual/12, f.annual==null?'':f.annual/360])]);
    addSheet('العمال', [['الاسم','الراتب الشهري','الجنسية','رقم الإقامة','انتهاء الإقامة','التكلفة السنوية'],
      ...C.active(state.workers).map(w => [w.name, w.salary ?? '', w.nationality||'', w.iqama||'', w.iqamaExpiry||'', C.workerAnnual(w)])]);
    addSheet('التوزيعات', [['السنة','الشهر','الصافي','الحصص','الحالة'],
      ...state.distributions.map(d => [d.year, C.MONTHS[d.month-1], d.net,
        d.shares.map(s => s.name+' '+s.pct+'٪='+s.amount).join('؛ '), d.status==='distributed'?'تم التوزيع':'لم يتم'])]);
    XLSX.writeFile(wb, 'shop-partners-export.xlsx');
    info('تم التصدير', 'نُزّل ملف Excel إلى جهازك. تحقق منه في مجلد التنزيلات.');
  };
  $('#expCsv').onclick = () => {
    const rows = [['النوع','التاريخ','البيان','نقدًا','شبكة','غير مصنّف','المجموع'],
      ...C.active(state.income).map(i => { const p = C.incomeParts(i);
        return ['دخل', i.date, i.note||'', p.cash, p.card, p.unclassified, p.total]; }),
      ...C.active(state.expenses).map(e => ['مصروف', e.date || (e.year+'-'+e.month), e.desc, '', '', '', e.amount])];
    const csv = '\ufeff' + rows.map(r => r.map(v => '"' + String(v).replace(/"/g,'""') + '"').join(',')).join('\n');
    download('shop-partners.csv', new Blob([csv], {type:'text/csv;charset=utf-8'}));
    info('تم التصدير', 'نُزّل ملف CSV إلى جهازك.');
  };
  $('#expJson').onclick = () => {
    download('shop-partners-backup.json', new Blob([JSON.stringify(state, null, 2)], {type:'application/json'}));
    info('تم النسخ الاحتياطي', 'نُزّلت النسخة إلى جهازك. احفظها في مكان آمن؛ فيها بيانات محلك كاملة.');
  };
  $('#restoreBtn').onclick = async () => {
    const file = $('#restoreFile').files[0];
    if (!file) return errorPopup('RST-01', 'اختر ملف النسخة الاحتياطية أولًا.');
    let parsed;
    try { parsed = JSON.parse(await file.text()); if (!parsed.settings) throw 0; }
    catch (e) { return errorPopup('RST-02', 'الملف ليس نسخة احتياطية صالحة من هذا البرنامج.'); }
    confirmNamed('استعادة النسخة الاحتياطية',
      'ستُستبدل بيانات «' + (state.settings.shopName || 'المحل الحالي') + '» الحالية على هذا الجهاز ببيانات النسخة المختارة. هذا الإجراء مؤثر؛ خذ نسخة احتياطية أولًا إن احتجتها.',
      'نعم، استعد النسخة', async () => {
        state = Object.assign(blankState(), parsed); saveLocal();
        await audit('استعادة نسخة احتياطية', file.name);
        info('تمت الاستعادة', 'استُعيدت البيانات. سجّل دخولك من جديد للمتابعة.');
        session = null; render();
      });
  };
}

function renderAudit() {
  shell('<div class="card"><h2>سجل التدقيق</h2>' +
    (state.audit.length ? '<div class="table-wrap"><table><tr><th>الوقت</th><th>من</th><th>الإجراء</th><th>التفاصيل</th></tr>' +
      state.audit.map(a => '<tr><td>' + esc(new Date(a.at).toLocaleString('ar-SA')) + '</td><td>' + esc(a.actor) + '</td><td>' +
        esc(a.action) + '</td><td>' + esc(a.detail) + '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">لا إجراءات مسجلة بعد.</div>') + '</div>');
}

const PERM_LABELS = [['addIncome','إضافة دخل'],['addExpense','إضافة مصروف'],
  ['viewReports','التقارير'],['viewWorkers','العمال']];
function permCheckboxes(attr, id, perms) {
  return PERM_LABELS.map(([k,label]) =>
    '<label style="display:inline-block;margin:4px"><input type="checkbox" ' + attr + '="' + esc(id) + ':' + k + '" ' +
    (perms && perms[k] ? 'checked' : '') + ' style="width:auto"> ' + label + '</label>').join('');
}
function cloudMembersCardHtml() {
  const members = state.members || [];
  return '<div class="card"><h2>أعضاء المزامنة</h2>' +
    '<p>أنت المدير. معرّفك UID: <code>' + esc(session.uid || '--') + '</code>. ' +
    'الشريك الجديد يسجّل دخوله مرة فيرى شاشة «بانتظار التفعيل» فيها بريده ومعرّفه UID؛ ' +
    'أضفه هنا بمعرّفه ليُفعَّل، فلا يُمنح أي حساب دورًا تلقائيًا.</p>' +
    (members.length ? '<div class="table-wrap"><table><tr><th>الاسم</th><th>البريد</th><th>UID</th><th>الدور</th><th>الحالة</th><th>الصلاحيات</th><th>إجراء</th></tr>' +
      members.map(m => '<tr><td>' + esc(m.name || '--') + '</td><td>' + esc(m.email || '--') + '</td><td><code>' + esc(m.uid) + '</code></td><td>' +
        (m.role === 'manager' ? 'مدير' : 'شريك/مستخدم') + '</td><td>' + (m.archived ? 'مؤرشف' : 'فاعل') + '</td><td>' +
        (m.role === 'manager' ? 'كاملة' : permCheckboxes('data-mperm', m.uid, m.perms)) + '</td><td>' +
        (m.uid === session.uid ? '<span class="muted">حسابك</span>'
          : '<button type="button" class="secondary" data-member-arch="' + esc(m.uid) + '">' +
            (m.archived ? 'استعادة العضوية' : 'أرشفة العضوية') + '</button>') +
        '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">لا أعضاء محمّلين بعد. أعد تسجيل الدخول بحساب المدير لتحميل القائمة.</div>') +
    '<div class="row"><button type="button" class="secondary" id="saveMemberPerms">حفظ صلاحيات الأعضاء</button></div>' +
    '<h3>إضافة عضو مزامنة</h3>' +
    '<label>معرّف العضو UID (من شاشة «بانتظار التفعيل» عنده)<input id="nmUid" autocomplete="off"></label>' +
    '<label>الاسم<input id="nmName"></label>' +
    '<label>البريد<input id="nmEmail" type="email" autocomplete="off"></label>' +
    '<label>الدور<select id="nmRole"><option value="partner">شريك/مستخدم</option>' +
    '<option value="manager">مدير (صلاحية كاملة)</option></select></label>' +
    '<div>' + permCheckboxes('data-nmperm', 'new', {addIncome:true,addExpense:true,viewReports:true,viewWorkers:false}) + '</div>' +
    '<div class="row"><button type="button" id="nmAdd">إضافة العضو وتفعيله</button></div></div>';
}
async function persistMember(member) {
  const clean = JSON.parse(JSON.stringify(member)); delete clean.uid;
  await cloud.db.collection('members').doc(member.uid).set(clean);
  const i = state.members.findIndex(m => m.uid === member.uid);
  if (i >= 0) state.members[i] = member; else state.members.push(member);
  saveLocal();
}
function wireCloudMembers() {
  const add = $('#nmAdd'); if (!add) return;
  add.onclick = () => {
    const memberUid = $('#nmUid').value.trim(), name = $('#nmName').value.trim(),
          email = $('#nmEmail').value.trim().toLowerCase(), role = $('#nmRole').value;
    if (!memberUid || memberUid.includes('/') || !name || !email)
      return errorPopup('MEM-01', 'أكمل معرّف UID والاسم والبريد.', 'اطلب من العضو معرّفه من شاشة «بانتظار التفعيل» عنده.');
    const existing = state.members.find(m => m.uid === memberUid);
    if (existing) return errorPopup('MEM-02',
      'هذا المعرّف عضو مسبقًا باسم «' + (existing.name || existing.email || memberUid) + '»' +
      (existing.archived ? ' وعضويته مؤرشفة.' : '.'),
      existing.archived ? 'استعد عضويته من الجدول أعلاه بدل إضافته من جديد.' : 'عدّل صلاحياته من الجدول أعلاه.');
    const perms = {}; PERM_LABELS.forEach(([k]) => {
      const cb = document.querySelector('[data-nmperm="new:' + k + '"]'); perms[k] = !!(cb && cb.checked); });
    confirmNamed('تفعيل عضوية «' + name + '»',
      'سيُمنح «' + name + '» (' + email + ') دور ' + (role === 'manager' ? 'مدير بصلاحية كاملة على بيانات المحل' : 'شريك/مستخدم بالصلاحيات المختارة') +
      ' ويستطيع الدخول والمزامنة فورًا.',
      'إضافة العضو وتفعيله', async () => {
        const member = { uid:memberUid, email, name, role, perms, archived:false,
          createdAt:new Date().toISOString(), createdBy:session.email };
        try { await persistMember(member); }
        catch (e) { return errorPopup('MEM-03', 'تعذر حفظ العضوية في قاعدة المزامنة.',
          'تأكد من الاتصال وأن قواعد Firestore المنشورة هي أحدث نسخة، ثم حاول مرة أخرى.'); }
        await audit('إضافة عضو مزامنة', name + ' (' + email + ') — ' + (role === 'manager' ? 'مدير' : 'شريك'));
        info('فُعّلت العضوية', 'يستطيع «' + name + '» تسجيل الدخول الآن والوصول بحسب دوره وصلاحياته.');
        render();
      });
  };
  $('#saveMemberPerms').onclick = () => {
    confirmNamed('حفظ صلاحيات الأعضاء',
      'ستُحفظ صلاحيات الشركاء كما هي مختارة في الجدول وتسري عند دخولهم التالي.',
      'حفظ الصلاحيات', async () => {
        try {
          for (const m of state.members) {
            if (m.role === 'manager') continue;
            const perms = {}; PERM_LABELS.forEach(([k]) => {
              const cb = document.querySelector('[data-mperm="' + m.uid + ':' + k + '"]');
              perms[k] = !!(cb && cb.checked); });
            m.perms = perms; await persistMember(m);
          }
        } catch (e) { return errorPopup('MEM-04', 'تعذر حفظ الصلاحيات.', 'تأكد من الاتصال ثم حاول مرة أخرى.'); }
        await audit('تعديل صلاحيات أعضاء المزامنة', 'حُفظت صلاحيات الشركاء');
        info('حُفظت الصلاحيات', 'تسري على الأعضاء عند دخولهم التالي.');
        render();
      });
  };
  document.querySelectorAll('[data-member-arch]').forEach(b => b.onclick = () => {
    const m = state.members.find(x => x.uid === b.dataset.memberArch);
    if (!m) return;
    confirmNamed((m.archived ? 'استعادة عضوية «' : 'أرشفة عضوية «') + (m.name || m.email) + '»',
      m.archived ? 'ستعود عضوية «' + (m.name || m.email) + '» فاعلة ويستطيع الدخول والمزامنة بحسب دوره.'
        : 'ستُؤرشف عضوية «' + (m.name || m.email) + '» فيفقد الوصول إلى بيانات المحل فورًا، دون حذف حسابه أو بياناته، ويمكن استعادتها.',
      m.archived ? 'استعادة العضوية' : 'أرشفة العضوية', async () => {
        m.archived = !m.archived;
        try { await persistMember(m); }
        catch (e) { m.archived = !m.archived;
          return errorPopup('MEM-05', 'تعذر تحديث العضوية.', 'تأكد من الاتصال ثم حاول مرة أخرى.'); }
        await audit((m.archived ? 'أرشفة' : 'استعادة') + ' عضوية مزامنة', (m.name || m.email));
        info(m.archived ? 'أُرشفت العضوية' : 'استُعيدت العضوية',
          m.archived ? 'فقد العضو الوصول إلى بيانات المحل، ويمكنك استعادة عضويته في أي وقت.'
                     : 'يستطيع العضو الدخول والمزامنة من جديد.');
        render();
      });
  });
}

function renderSettings() {
  const s = state.settings;
  let partners = JSON.parse(JSON.stringify(s.partners));
  shell('<div class="card"><h2>الإعدادات</h2>' +
    '<p>اسم المحل والمدير والشركاء يُدارون من هنا فقط، وينعكس أي تعديل فورًا على الترويسة والتقارير والتوزيعات القادمة. ' +
    'التوزيعات المغلقة سابقًا تحتفظ بلقطتها ولا تتغير.</p>' +
    '<label>اسم المحل<input id="stShop" value="' + esc(s.shopName) + '"></label>' +
    '<label>اسم المدير<input id="stManager" value="' + esc(s.managerName) + '"></label>' +
    '<label>العملة<input id="stCurrency" value="' + esc(s.currency) + '"></label>' +
    '<label>شهر بداية السنة المالية<select id="stFiscal">' + C.MONTHS.map((m,i) =>
      '<option value="' + (i+1) + '" ' + (s.fiscalStartMonth === i+1 ? 'selected' : '') + '>' + m + '</option>').join('') + '</select></label>' +
    '<h3>الشركاء ونسبهم (مجموع الفاعلين 100٪)</h3><div id="stPartners">' + partnerRowsHtml(partners) + '</div>' +
    '<div class="row"><button type="button" class="secondary" id="stAddPartner">إضافة شريك</button>' +
    '<button type="button" id="stSave">حفظ الإعدادات</button></div></div>' +

    (cloud ? cloudMembersCardHtml() :
    '<div class="card"><h2>المستخدمون والصلاحيات (محلي)</h2>' +
    (state.users.length ? '<div class="table-wrap"><table><tr><th>الاسم</th><th>البريد</th><th>الدور</th><th>الصلاحيات</th></tr>' +
      state.users.map(u => '<tr><td>' + esc(u.name) + '</td><td>' + esc(u.email) + '</td><td>' +
        (u.role === 'manager' ? 'مدير' : 'شريك/مستخدم') + '</td><td>' +
        (u.role === 'manager' ? 'كاملة' : ['addIncome:إضافة دخل','addExpense:إضافة مصروف','viewReports:التقارير','viewWorkers:العمال']
          .map(x => { const [k,label] = x.split(':');
            return '<label style="display:inline-block;margin:4px"><input type="checkbox" data-perm="' + u.id + ':' + k + '" ' +
              (u.perms[k] ? 'checked' : '') + ' style="width:auto"> ' + label + '</label>'; }).join('')) +
        '</td></tr>').join('') + '</table></div>' : '<div class="empty">لا مستخدمين بعد.</div>') +
    '<h3>إضافة شريك/مستخدم محلي</h3>' +
    '<label>الاسم<input id="nuName"></label><label>البريد<input id="nuEmail" type="email" autocomplete="off"></label>' +
    pwField('nuPass', 'كلمة مرور مؤقتة (8 أحرف على الأقل) — سلّمها له بنفسك') +
    '<div class="row"><button type="button" id="nuAdd">إضافة المستخدم</button>' +
    '<button type="button" class="secondary" id="savePerms">حفظ الصلاحيات</button></div></div>') +

    '<div class="card"><h2>المزامنة (Firebase Spark المجاني)</h2>' +
    '<p>' + (cloud ? 'المزامنة مفعّلة الآن.' : 'محلي فقط — المزامنة غير مفعّلة بعد.') + ' ' +
    ({embedded:'إعدادات المزامنة مضمّنة في البرنامج المنشور، فلا يحتاج العميل لصق شيء؛ سجّل الخروج والدخول بحساب المدير السحابي.',
      override:'تستخدم هذا الجهاز إعدادات مزامنة خاصة لصقها المدير هنا، وهي تتقدم على المضمّنة في البرنامج.',
      disabled:'المزامنة موقوفة على هذا الجهاز بقرار المدير، رغم وجود إعدادات مضمّنة أو محفوظة.',
      none:'لتفعيلها: أنشئ مشروع Firebase مجانيًا بنفسك واتبع «دليل إعداد المزامنة» في ملفات البرنامج، ' +
        'ثم ضع إعدادات الويب في assets/config.js قبل النشر أو الصقها هنا تجاوزًا لهذا الجهاز.'}[firebaseConfigSource()]) +
    ' لا يُمنح أي حساب دور المدير تلقائيًا: المدير الأول يطابق مستند system/bootstrap في لوحة Firebase، ' +
    'وبقية الأعضاء يفعّلهم المدير من «أعضاء المزامنة» بمعرّف UID. لا تُنشأ أي خدمة مدفوعة.</p>' +
    '<label>تجاوز إعدادات Firebase على هذا الجهاز (JSON، اختياري)<textarea id="fbConfig" rows="5" placeholder=\'{"apiKey":"…","authDomain":"…","projectId":"…"}\'>' +
    esc(state.firebaseConfig ? JSON.stringify(state.firebaseConfig) : '') + '</textarea></label>' +
    '<div class="row"><button type="button" id="fbSave">حفظ التجاوز وتفعيل المزامنة</button>' +
    (state.firebaseDisabled
      ? '<button type="button" class="secondary" id="fbOn">إعادة تفعيل المزامنة على هذا الجهاز</button>'
      : (effectiveFirebaseConfig() ? '<button type="button" class="secondary" id="fbOff">إيقاف المزامنة على هذا الجهاز</button>' : '')) + '</div>' +
    '<h3>تغيير كلمة مروري المحلية</h3>' + pwField('myNewPass', 'كلمة المرور الجديدة (8 أحرف على الأقل)') +
    '<div class="row"><button type="button" class="secondary" id="myPassBtn">تغيير كلمة المرور</button></div></div>');
  wireEyes();
  wireCloudMembers();
  wirePartnerArchive(partners, '#stPartners');
  $('#stAddPartner').onclick = () => { partners = readPartnerRows(partners); partners.push({name:'',pct:null});
    $('#stPartners').innerHTML = partnerRowsHtml(partners); wirePartnerArchive(partners, '#stPartners'); };
  $('#stSave').onclick = () => {
    const newPartners = readPartnerRows(partners);
    const perr = validatePartners(newPartners);
    if (perr) return errorPopup('SET-01', perr, 'عدّل النسب حتى يساوي مجموع الفاعلين 100٪ ثم احفظ.');
    const shop = $('#stShop').value.trim(), manager = $('#stManager').value.trim();
    if (!shop || !manager) return errorPopup('SET-02', 'اسم المحل واسم المدير لا يكونان فارغين.');
    confirmNamed('حفظ تعديل الإعدادات والشركاء',
      'سيُحفظ اسم المحل «' + shop + '» والمدير «' + manager + '» والشركاء ونسبهم، وينعكس ذلك فورًا على الترويسة والتقارير والتوزيعات القادمة. ' +
      'التوزيعات المغلقة سابقًا تحتفظ بلقطة أسمائها ونسبها وقت إغلاقها ولا تتغير بأثر رجعي.',
      'حفظ الإعدادات', async () => {
        state.settings.shopName = shop; state.settings.managerName = manager;
        state.settings.currency = $('#stCurrency').value.trim() || state.settings.currency;
        state.settings.fiscalStartMonth = +$('#stFiscal').value;
        state.settings.partners = newPartners;
        const me = state.users.find(u => u.email === session.email);
        if (me && me.role === 'manager') me.name = manager;
        session.name = manager;
        await persistSettings();
        await audit('تعديل الإعدادات', 'المحل «' + shop + '»، المدير «' + manager + '»، الشركاء: ' +
          newPartners.filter(p=>!p.archived).map(p => p.name + ' ' + p.pct + '٪').join('، '));
        info('حُفظت الإعدادات', 'انعكس التعديل على الترويسة والتقارير والتوزيعات القادمة.');
        render();
      });
  };
  const nuAddBtn = $('#nuAdd'); if (nuAddBtn) nuAddBtn.onclick = async () => {
    const name = $('#nuName').value.trim(), email = $('#nuEmail').value.trim().toLowerCase(), pass = $('#nuPass').value;
    if (!name || !email) return errorPopup('USR-01', 'أكمل الاسم والبريد.');
    if (pass.length < 8) return errorPopup('USR-02', 'كلمة المرور المؤقتة قصيرة؛ اجعلها 8 أحرف على الأقل.');
    if (state.users.some(u => u.email === email)) return errorPopup('USR-03', 'هذا البريد مسجل مسبقًا.', 'استخدم بريدًا آخر أو عدّل صلاحيات المستخدم الحالي.');
    const salt = uid();
    state.users.push({ id:uid(), email, name, role:'partner', salt, passHash:await hashPass(pass, salt),
      perms:{addIncome:true,addExpense:true,viewReports:true,viewWorkers:false} });
    saveLocal(); await audit('إضافة مستخدم', name + ' (' + email + ')');
    info('أُضيف المستخدم', 'سلّم «' + name + '» بريده وكلمة المرور المؤقتة بنفسك، واضبط صلاحياته من الجدول أعلاه ثم «حفظ الصلاحيات».');
    render();
  };
  const savePermsBtn = $('#savePerms'); if (savePermsBtn) savePermsBtn.onclick = async () => {
    document.querySelectorAll('[data-perm]').forEach(cb => {
      const [id, k] = cb.dataset.perm.split(':');
      const u = state.users.find(x => x.id === id); if (u) u.perms[k] = cb.checked;
    });
    saveLocal(); await audit('تعديل صلاحيات', 'حُفظت صلاحيات المستخدمين');
    info('حُفظت الصلاحيات', 'تسري على المستخدمين عند دخولهم التالي.');
  };
  $('#fbSave').onclick = async ev => {
    const btn = ev.target; btn.disabled = true; btn.textContent = 'جارٍ التفعيل…';
    try {
      const cfg = JSON.parse($('#fbConfig').value);
      if (!cfg.apiKey || !cfg.projectId || !cfg.authDomain) throw {code:'FB-01', msg:'الإعدادات ناقصة؛ يلزم apiKey وauthDomain وprojectId.'};
      state.firebaseConfig = cfg; state.firebaseDisabled = false; saveLocal();
      await initCloud();
      info('حُفظ تجاوز إعدادات المزامنة', 'سجّل الخروج ثم الدخول بحساب المدير السحابي. لا يُمنح المدير دوره تلقائيًا: يلزم أن يطابق معرّفه UID قيمة managerUid في مستند system/bootstrap المنشأ من لوحة Firebase، وبعدها يفعّل الشركاء من «أعضاء المزامنة» بمعرّف UID.');
    } catch (e) { errorPopup(e.code || 'FB-02', e.msg || 'تعذر قراءة الإعدادات.', 'الصق JSON إعدادات الويب كما هو من لوحة Firebase ثم حاول مرة أخرى.'); }
    btn.disabled = false; btn.textContent = 'حفظ التجاوز وتفعيل المزامنة';
  };
  const off = $('#fbOff');
  if (off) off.onclick = () => confirmNamed('إيقاف المزامنة على هذا الجهاز',
    'سيعود البرنامج محليًا على هذا الجهاز فقط وستخرج من حسابك السحابي، وتبقى بياناتك السحابية كما هي في مشروعك.', 'إيقاف المزامنة',
    async () => { await audit('إيقاف المزامنة', 'على هذا الجهاز');
      if (cloud) await cloud.auth.signOut();
      state.firebaseDisabled = true; cloud = null; session = null; saveLocal(); render(); });
  const on = $('#fbOn');
  if (on) on.onclick = () => confirmNamed('إعادة تفعيل المزامنة على هذا الجهاز',
    'ستعود المزامنة بالإعدادات المضمّنة أو المحفوظة، وستسجّل دخولك بحسابك السحابي من جديد.', 'إعادة التفعيل',
    async () => { state.firebaseDisabled = false; saveLocal();
      info('أُعيد تفعيل المزامنة', 'سجّل خروجك ثم الدخول بحسابك السحابي لتفعيل المزامنة على هذا الجهاز.'); render(); });
  $('#myPassBtn').onclick = async () => {
    const pass = $('#myNewPass').value;
    if (pass.length < 8) return errorPopup('USR-04', 'كلمة المرور قصيرة؛ اجعلها 8 أحرف على الأقل.');
    const me = state.users.find(u => u.email === session.email);
    if (!me) return errorPopup('USR-05', 'حسابك سحابي؛ غيّر كلمة المرور من رابط «نسيت كلمة المرور» في شاشة الدخول.');
    me.salt = uid(); me.passHash = await hashPass(pass, me.salt); saveLocal();
    await audit('تغيير كلمة المرور', session.email);
    info('تم التغيير', 'استخدم كلمة المرور الجديدة عند دخولك التالي.');
  };
}

/* المزامنة السحابية: تُحمَّل مكتبات Firebase عند وجود إعدادات فقط */
function loadScript(src) { return new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
async function initCloud() {
  const cfg = effectiveFirebaseConfig();
  if (!cfg) throw {code:'FB-03', msg:'لا إعدادات مزامنة مضمّنة أو محفوظة، أو المزامنة موقوفة على هذا الجهاز.'};
  const configKey = cfg.projectId + '|' + cfg.apiKey;
  if (cloud) {
    if (cloud.configKey !== configKey)
      throw {code:'FB-04', msg:'تغيّرت إعدادات المزامنة أثناء الجلسة.', next:'أعد تحميل الصفحة ثم سجّل دخولك من جديد.'};
    return cloud;
  }
  const base = 'https://www.gstatic.com/firebasejs/10.14.1/';
  await loadScript(base + 'firebase-app-compat.js');
  await loadScript(base + 'firebase-auth-compat.js');
  await loadScript(base + 'firebase-firestore-compat.js');
  if (!firebase.apps.length) firebase.initializeApp(cfg);
  cloud = { auth: firebase.auth(), db: firebase.firestore(), configKey };
  return cloud;
}
async function cloudLogin(email, pass) {
  await initCloud();
  let cred;
  try { cred = await cloud.auth.signInWithEmailAndPassword(email, pass); }
  catch (e) { throw {code:'AUTH-10', msg:'تعذر الدخول السحابي؛ تأكد من البريد وكلمة المرور وأن الحساب أُنشئ في مشروعك.'}; }
  const uidFb = cred.user.uid;
  const memberRef = cloud.db.collection('members').doc(uidFb);
  let member = null, bootstrap = null;
  try {
    const memberDoc = await memberRef.get();
    member = memberDoc.exists ? memberDoc.data() : null;
    if (!member) {
      const bootDoc = await cloud.db.collection('system').doc('bootstrap').get();
      bootstrap = bootDoc.exists ? bootDoc.data() : null;
    }
  } catch (e) {
    await cloud.auth.signOut();
    throw {code:'AUTH-11', msg:'تعذر التحقق من عضويتك في قاعدة المزامنة.',
      next:'تأكد من الاتصال وأن قواعد Firestore المنشورة هي أحدث نسخة، ثم حاول مرة أخرى.'};
  }
  const decision = C.activationDecision(member, uidFb, bootstrap);
  if (decision === 'bootstrap-manager') {
    /* المدير الأول فقط: يطابق UID قيمة managerUid في system/bootstrap المنشأ من اللوحة */
    member = { email, name: state.settings.managerName || email, role:'manager', archived:false,
      perms:{addIncome:true,addExpense:true,viewReports:true,viewWorkers:true},
      createdAt:new Date().toISOString(), createdBy:'bootstrap' };
    try { await memberRef.set(member); }
    catch (e) { await cloud.auth.signOut();
      throw {code:'AUTH-12', msg:'تعذر إنشاء عضوية المدير رغم مطابقة الإقلاع.',
        next:'تأكد أن قواعد Firestore المنشورة هي أحدث نسخة وأن managerUid يطابق حسابك، ثم حاول مرة أخرى.'}; }
  } else if (decision !== 'active') {
    /* لا مدير تلقائيًا: حساب بلا عضوية فاعلة يخرج فورًا ويرى شاشة انتظار التفعيل بمعرّفه */
    pendingActivation = { email, uid: uidFb, reason: decision };
    session = null;
    await cloud.auth.signOut();
    cloud = null;
    return;
  }
  pendingActivation = null;
  session = { email, name: member.name || email, role: member.role, perms: member.perms || {}, uid: uidFb };
  await loadCloudData();
}
async function cloudSignup(email, pass) {
  await initCloud();
  let cred;
  try { cred = await cloud.auth.createUserWithEmailAndPassword(email, pass); }
  catch (e) {
    const map = {
      'auth/email-already-in-use': {code:'AUTH-20', msg:'هذا البريد مستخدم في حساب موجود.',
        next:'سجّل دخولك به من شاشة الدخول، أو استخدم «نسيت كلمة المرور» إن نسيتها.'},
      'auth/weak-password': {code:'AUTH-21', msg:'كلمة المرور ضعيفة؛ اجعلها 8 أحرف على الأقل.',
        next:'اختر كلمة مرور أطول ثم حاول مرة أخرى.'},
      'auth/invalid-email': {code:'AUTH-22', msg:'البريد الإلكتروني غير صحيح.',
        next:'راجع كتابة البريد ثم حاول مرة أخرى.'}
    };
    throw map[e && e.code] || {code:'AUTH-24', msg:'تعذر إنشاء الحساب.',
      next:'تأكد من الاتصال والبريد ثم حاول مرة أخرى.'};
  }
  /* إنشاء الحساب وحده لا يمنح دورًا ولا وصولًا: خروج فوري وشاشة انتظار التفعيل بالمعرّف */
  pendingActivation = { email, uid: cred.user.uid, reason: 'pending' };
  session = null;
  await cloud.auth.signOut();
  cloud = null;
}
async function loadCloudData() {
  const cols = ['income','expenses','fixed','workers','distributions'];
  for (const col of cols) {
    const snap = await cloud.db.collection(col).get();
    state[col] = snap.docs.map(d => d.data());
  }
  if (isManager()) {
    const auditSnap = await cloud.db.collection('audit').get();
    state.audit = auditSnap.docs.map(d => d.data())
      .sort((a,b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
    const membersSnap = await cloud.db.collection('members').get();
    state.members = membersSnap.docs.map(d => Object.assign({uid:d.id}, d.data()));
  }
  const settingsDoc = await cloud.db.collection('settings').doc('main').get();
  if (settingsDoc.exists) state.settings = settingsDoc.data();
  saveLocal();
}

function render() {
  renderHeader();
  if (pendingActivation) return renderPending();
  if (!session && !state.settings.setupDone && !effectiveFirebaseConfig()) return renderSetup();
  if (!session) return authScreen === 'signup' && effectiveFirebaseConfig() ? renderSignup() : renderLogin();
  if (!state.settings.setupDone) return renderSetup();
  ({dashboard:renderDashboard, income:renderIncome, expenses:renderExpenses, fixed:renderFixed,
    workers:renderWorkers, closing:renderClosing, stats:renderStats, transfer:renderTransfer,
    audit:renderAudit, settings:renderSettings}[view] || renderDashboard)();
}
$('#themeBtn').onclick = () => {
  const themes = ['', 'sand', 'sky'];
  const next = themes[(themes.indexOf(document.body.dataset.theme || '') + 1) % themes.length];
  document.body.dataset.theme = next; localStorage.setItem(LS_KEY + '.theme', next);
};
document.body.dataset.theme = localStorage.getItem(LS_KEY + '.theme') || '';
$('#signOutBtn').onclick = () => confirmNamed('تسجيل الخروج', 'ستخرج من حسابك على هذا الجهاز، وتبقى بياناتك محفوظة.', 'تسجيل الخروج',
  async () => { if (cloud) await cloud.auth.signOut(); cloud = null; session = null; pendingActivation = null; view = 'dashboard'; render(); });
render();
