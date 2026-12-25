/* نواة حسابات واستيراد «مدير المحل والشركاء» — دوال نقية قابلة للاختبار */
(function (root) {
  'use strict';
  var MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
  var WORKER_COSTS = [
    ['salary','الراتب'],['passport','الجوازات'],['laborOffice','مكتب العمل'],['medical','التأمين الطبي'],
    ['social','التأمينات الاجتماعية'],['tickets','تذاكر السفر'],['housing','أجار السكن'],
    ['housingElectric','كهرباء السكن'],['housingWater','مياه السكن'],['transport','النقل']
  ];
  function num(v){ var n = Number(v); return isFinite(n) ? n : 0; }
  function active(list){ return (list||[]).filter(function(x){ return !x.archived; }); }
  function ymOf(item){
    if (item.date) { var p = String(item.date).split('-'); return {y:+p[0], m:+p[1]}; }
    return {y:+item.year, m:+item.month};
  }
  function inMonth(item,y,m){ var t=ymOf(item); return t.y===y && t.m===m; }
  function fixedShopAnnual(state){ return active(state.fixed).reduce(function(s,f){ return s+num(f.annual); },0); }
  function workerAnnual(w){ return WORKER_COSTS.reduce(function(s,c){ return s+num(w.costs && w.costs[c[0]]); },0); }
  function workersAnnual(state){ return active(state.workers).reduce(function(s,w){ return s+workerAnnual(w); },0); }
  function fixedMonthlyTotal(state){ return (fixedShopAnnual(state)+workersAnnual(state))/12; }
  function monthSummary(state,y,m){
    var income = active(state.income).filter(function(i){return inMonth(i,y,m);}).reduce(function(s,i){return s+num(i.amount);},0);
    var variable = active(state.expenses).filter(function(e){return inMonth(e,y,m);}).reduce(function(s,e){return s+num(e.amount);},0);
    var fixed = income>0 ? fixedMonthlyTotal(state) : 0; /* منطق الملف المرجعي: لا ثابتة في شهر بلا دخل */
    var net = income - fixed - variable;
    var dist = active(state.distributions).filter(function(d){return d.year===y&&d.month===m;})[0] || null;
    return {year:y,month:m,income:income,variable:variable,fixed:fixed,totalExpenses:fixed+variable,net:net,cashBox:net,
      distribution:dist, distributed: !!(dist&&dist.status==='distributed'),
      remaining: dist&&dist.status==='distributed' ? 0 : net};
  }
  function yearSummary(state,y){
    var rows=[]; for(var m=1;m<=12;m++) rows.push(monthSummary(state,y,m));
    var t={income:0,variable:0,fixed:0,totalExpenses:0,net:0};
    rows.forEach(function(r){ t.income+=r.income;t.variable+=r.variable;t.fixed+=r.fixed;t.totalExpenses+=r.totalExpenses;t.net+=r.net; });
    t.rows=rows; return t;
  }
  function sharesFor(state,net){
    return (state.settings.partners||[]).map(function(p){
      return {partnerId:p.id,name:p.name,pct:num(p.pct),amount:net*num(p.pct)/100};
    });
  }
  function partnersPctTotal(partners){ return (partners||[]).reduce(function(s,p){return s+num(p.pct);},0); }
  function iqamaAlerts(state,today){
    var t = today ? new Date(today+'T00:00:00') : new Date();
    return active(state.workers).filter(function(w){ return w.iqamaExpiry; }).map(function(w){
      var days = Math.round((new Date(w.iqamaExpiry+'T00:00:00')-t)/86400000);
      return {worker:w,days:days};
    }).filter(function(a){ return a.days<=30; }).sort(function(a,b){return a.days-b.days;});
  }
  /* استيراد عام اختياري: يقرأ بنية أوراق مشابهة للمرجع، دون أي بيانات مضمّنة */
  function cell(aoa,r,c){ return aoa && aoa[r] ? aoa[r][c] : undefined; }
  function parseWorkbook(sheets,year){
    var out={income:[],expenses:[],fixed:[],workers:[],partners:[],counts:{},totals:{income:0,expenses:0,fixedAnnual:0,workersAnnual:0}};
    var inc=sheets['الدخل اليومي'];
    if(inc){ for(var m=0;m<12;m++){ var row=6+m*3; for(var d=1;d<=31;d++){ var v=num(cell(inc,row,2+d));
      if(v!==0){ out.income.push({date:year+'-'+String(m+1).padStart(2,'0')+'-'+String(d).padStart(2,'0'),amount:v,note:''}); out.totals.income+=v; } } } }
    var exp=sheets['المصاريف اليومية'];
    if(exp){ for(var m2=0;m2<12;m2++){ var base=1+m2*5; for(var r=10;r<102;r++){ var desc=cell(exp,r,base+2), amt=num(cell(exp,r,base+3));
      if(desc && amt!==0){ out.expenses.push({date:null,year:year,month:m2+1,desc:String(desc).trim(),amount:amt,category:'مستورد'}); out.totals.expenses+=amt; } } } }
    var fx=sheets['المصاريف الثابتة'];
    if(fx){ for(var r2=6;r2<26;r2++){ var name=cell(fx,r2,2), annual=num(cell(fx,r2,3));
      if(name && annual!==0){ out.fixed.push({name:String(name).trim(),annual:annual}); out.totals.fixedAnnual+=annual; } } }
    var wk=sheets['مصاريف العمال'];
    if(wk){ var labels=[]; for(var i=0;i<16;i++){ var lb=cell(wk,4+i,2); if(lb) labels.push(String(lb).trim()); }
      for(var b=0;b<25;b++){ var col=3+b*4; var wname=cell(wk,2,col); var costs={}, tot=0;
        WORKER_COSTS.forEach(function(c,idx){ var v=num(cell(wk,4+idx,col)); if(v!==0){costs[c[0]]=v;tot+=v;} });
        if(wname && typeof wname==='string' && tot>0){ out.workers.push({name:wname.trim(),salary:costs.salary?costs.salary/12:null,nationality:'',iqama:'',iqamaExpiry:'',costs:costs}); out.totals.workersAnnual+=tot; } } }
    out.counts={income:out.income.length,expenses:out.expenses.length,fixed:out.fixed.length,workers:out.workers.length};
    out.totals.fixedMonthly=(out.totals.fixedAnnual+out.totals.workersAnnual)/12;
    out.totals.net=out.totals.income-out.totals.expenses-out.totals.fixedMonthly*12;
    return out;
  }
  /* المزامنة الآمنة: إعدادات صالحة؟ وأيّها الفعّال؟ ومن يحق له الدخول؟ */
  function validFirebaseConfig(cfg){
    return !!(cfg && cfg.apiKey && cfg.authDomain && cfg.projectId);
  }
  function effectiveFirebaseConfig(embedded, override, disabled){
    if(disabled) return null;
    if(validFirebaseConfig(override)) return override;
    if(validFirebaseConfig(embedded)) return embedded;
    return null;
  }
  /* قرار التفعيل عند الدخول السحابي: لا مدير تلقائيًا أبدًا.
     bootstrap = مستند system/bootstrap المنشأ يدويًا من لوحة Firebase وفيه managerUid. */
  function activationDecision(member, uid, bootstrap){
    if(member && member.archived) return 'archived';
    if(member && (member.role==='manager' || member.role==='partner')) return 'active';
    if(member) return 'pending';
    if(!bootstrap || !bootstrap.managerUid) return 'bootstrap-missing';
    if(uid && uid===bootstrap.managerUid) return 'bootstrap-manager';
    return 'pending';
  }
  var api={MONTHS:MONTHS,WORKER_COSTS:WORKER_COSTS,num:num,active:active,inMonth:inMonth,fixedShopAnnual:fixedShopAnnual,
    validFirebaseConfig:validFirebaseConfig,effectiveFirebaseConfig:effectiveFirebaseConfig,activationDecision:activationDecision,
    workerAnnual:workerAnnual,workersAnnual:workersAnnual,fixedMonthlyTotal:fixedMonthlyTotal,monthSummary:monthSummary,
    yearSummary:yearSummary,sharesFor:sharesFor,partnersPctTotal:partnersPctTotal,iqamaAlerts:iqamaAlerts,parseWorkbook:parseWorkbook};
  if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.ShopCore=api;
})(typeof window!=='undefined'?window:this);
