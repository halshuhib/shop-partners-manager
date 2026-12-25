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
  /* دخل نقدًا/شبكة: القيد الجديد cash+card، والقديم بمبلغ واحد غير مصنّف لا يُخترع تصنيفه */
  function incomeParts(i){
    i=i||{};
    var hasCash=i.cash!==undefined&&i.cash!==null&&i.cash!=='';
    var hasCard=i.card!==undefined&&i.card!==null&&i.card!=='';
    var hasUnc=i.unclassified!==undefined&&i.unclassified!==null&&i.unclassified!=='';
    if(hasCash||hasCard||hasUnc){
      var cash=num(i.cash), card=num(i.card), unclassified=num(i.unclassified);
      return {cash:cash,card:card,unclassified:unclassified,total:cash+card+unclassified,classified:hasCash||hasCard};
    }
    var amount=num(i.amount);
    return {cash:0,card:0,unclassified:amount,total:amount,classified:false};
  }
  function incomeTotal(i){ return incomeParts(i).total; }
  function validateIncome(cashRaw,cardRaw){
    var cash=(cashRaw===''||cashRaw===null||cashRaw===undefined)?0:Number(cashRaw);
    var card=(cardRaw===''||cardRaw===null||cardRaw===undefined)?0:Number(cardRaw);
    if(!isFinite(cash)||!isFinite(card)) return {ok:false,code:'INC-03',msg:'أدخل أرقامًا صحيحة في حقلي نقدًا وشبكة.'};
    if(cash<0||card<0) return {ok:false,code:'INC-04',msg:'لا تُقبل قيم سالبة في الدخل.'};
    if(cash+card<=0) return {ok:false,code:'INC-01',msg:'أدخل مبلغًا في نقدًا أو شبكة أو كليهما، والمجموع يجب أن يكون أكبر من صفر.'};
    return {ok:true,cash:cash,card:card,unclassified:0,amount:cash+card,total:cash+card};
  }
  function fixedShopAnnual(state){ return active(state.fixed).reduce(function(s,f){ return s+num(f.annual); },0); }
  function workerAnnual(w){ return WORKER_COSTS.reduce(function(s,c){ return s+num(w.costs && w.costs[c[0]]); },0); }
  function workersAnnual(state){ return active(state.workers).reduce(function(s,w){ return s+workerAnnual(w); },0); }
  function fixedMonthlyTotal(state){ return (fixedShopAnnual(state)+workersAnnual(state))/12; }
  function monthSummary(state,y,m){
    var incomeItems = active(state.income).filter(function(i){return inMonth(i,y,m);});
    var incomeCash=0,incomeCard=0,incomeUnclassified=0;
    incomeItems.forEach(function(i){ var p=incomeParts(i); incomeCash+=p.cash; incomeCard+=p.card; incomeUnclassified+=p.unclassified; });
    var income = incomeCash+incomeCard+incomeUnclassified;
    var variable = active(state.expenses).filter(function(e){return inMonth(e,y,m);}).reduce(function(s,e){return s+num(e.amount);},0);
    var fixed = income>0 ? fixedMonthlyTotal(state) : 0; /* منطق الملف المرجعي: لا ثابتة في شهر بلا دخل */
    var net = income - fixed - variable;
    var dist = active(state.distributions).filter(function(d){return d.year===y&&d.month===m;})[0] || null;
    return {year:y,month:m,income:income,incomeCash:incomeCash,incomeCard:incomeCard,incomeUnclassified:incomeUnclassified,variable:variable,fixed:fixed,totalExpenses:fixed+variable,net:net,cashBox:net,
      distribution:dist, distributed: !!(dist&&dist.status==='distributed'),
      remaining: dist&&dist.status==='distributed' ? 0 : net};
  }
  function yearSummary(state,y){
    var rows=[]; for(var m=1;m<=12;m++) rows.push(monthSummary(state,y,m));
    var t={income:0,incomeCash:0,incomeCard:0,incomeUnclassified:0,variable:0,fixed:0,totalExpenses:0,net:0};
    rows.forEach(function(r){ t.income+=r.income;t.incomeCash+=r.incomeCash;t.incomeCard+=r.incomeCard;t.incomeUnclassified+=r.incomeUnclassified;t.variable+=r.variable;t.fixed+=r.fixed;t.totalExpenses+=r.totalExpenses;t.net+=r.net; });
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
    var out={income:[],expenses:[],fixed:[],workers:[],partners:[],counts:{},totals:{income:0,incomeCash:0,incomeCard:0,incomeUnclassified:0,expenses:0,fixedAnnual:0,workersAnnual:0}};
    function pushIncome(date,cash,card,unclassified,note){
      cash=num(cash); card=num(card); unclassified=num(unclassified);
      var total=cash+card+unclassified;
      if(total===0) return;
      out.income.push({date:date,cash:cash,card:card,unclassified:unclassified,amount:total,note:note||''});
      out.totals.income+=total; out.totals.incomeCash+=cash; out.totals.incomeCard+=card; out.totals.incomeUnclassified+=unclassified;
    }
    function normLabel(v){ return String(v==null?'':v).replace(/[ً-ٰٟ]/g,'').replace(/\s+/g,' ').trim(); }
    function isCashLabel(v){ var t=normLabel(v); return t==='نقدا'||t==='نقد'||t.indexOf('نقد')===0; }
    function isCardLabel(v){ var t=normLabel(v); return t==='شبكة'||t.indexOf('شبكة')===0||t.indexOf('مدى')>=0||t.indexOf('بطاق')>=0; }
    function parseIncomeTabular(inc){
      for(var hr=0;hr<Math.min(inc.length,12);hr++){
        var row=inc[hr]||[], cols={date:-1,cash:-1,card:-1,amount:-1,note:-1};
        row.forEach(function(v,c){ var t=normLabel(v);
          if(t==='التاريخ'||t==='تاريخ') cols.date=c;
          else if(isCashLabel(t)) cols.cash=c;
          else if(isCardLabel(t)) cols.card=c;
          else if(t==='المبلغ'||t==='المجموع'||t==='الإجمالي'||t==='الاجمالي') cols.amount=c;
          else if(t==='ملاحظة'||t==='البيان') cols.note=c;
        });
        if(cols.date>=0&&(cols.cash>=0||cols.card>=0||cols.amount>=0)){
          for(var r=hr+1;r<inc.length;r++){
            var rawDate=cell(inc,r,cols.date); if(!rawDate) continue;
            var date=String(rawDate).slice(0,10);
            if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
            var note=cols.note>=0?String(cell(inc,r,cols.note)||''):'';
            if(cols.cash>=0||cols.card>=0) pushIncome(date,cell(inc,r,cols.cash),cell(inc,r,cols.card),0,note);
            else pushIncome(date,0,0,cell(inc,r,cols.amount),note);
          }
          return true;
        }
      }
      return false;
    }
    var inc=sheets['الدخل اليومي'];
    if(inc && !parseIncomeTabular(inc)){
      for(var m=0;m<12;m++){
        var baseRow=6+m*3, cashRow=-1, cardRow=-1;
        /* شبكة الأشهر: صفّا نقدًا/شبكة موسومان داخل كتلة الشهر إن وُجدا */
        for(var rr=Math.max(0,baseRow-2);rr<=baseRow+2&&rr<inc.length;rr++){
          for(var cc=0;cc<3;cc++){
            if(isCashLabel(cell(inc,rr,cc))) cashRow=rr;
            if(isCardLabel(cell(inc,rr,cc))) cardRow=rr;
          }
        }
        for(var d=1;d<=31;d++){
          var date=year+'-'+String(m+1).padStart(2,'0')+'-'+String(d).padStart(2,'0');
          if(cashRow>=0||cardRow>=0) pushIncome(date,cashRow>=0?cell(inc,cashRow,2+d):0,cardRow>=0?cell(inc,cardRow,2+d):0,0,'');
          else pushIncome(date,0,0,cell(inc,baseRow,2+d),'');
        }
      }
    }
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
    incomeParts:incomeParts,incomeTotal:incomeTotal,validateIncome:validateIncome,workerAnnual:workerAnnual,workersAnnual:workersAnnual,fixedMonthlyTotal:fixedMonthlyTotal,monthSummary:monthSummary,
    yearSummary:yearSummary,sharesFor:sharesFor,partnersPctTotal:partnersPctTotal,iqamaAlerts:iqamaAlerts,parseWorkbook:parseWorkbook};
  if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.ShopCore=api;
})(typeof window!=='undefined'?window:this);
