(function(root){'use strict';

function dateNumber(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return NaN;
  var number=Date.parse(value+'T00:00:00Z');
  return isNaN(number)||new Date(number).toISOString().slice(0,10)!==value?NaN:number;
}

function addDays(value,days){
  var number=dateNumber(value);
  return isNaN(number)?value:new Date(number+days*86400000).toISOString().slice(0,10);
}

function items(draft){
  var tasks=(draft.queuedTasks||[]).map(function(item,index){return {kind:'task',item:item,index:index};});
  var sorted=tasks.slice().sort(function(left,right){
    var a=Number(left.item.sequenceIndex||0)||0,b=Number(right.item.sequenceIndex||0)||0;
    if(a&&!b)return -1;
    if(!a&&b)return 1;
    return a-b||left.index-right.index;
  });
  sorted.forEach(function(entry,index){
    entry.previous=index?sorted[index-1]:null;
  });
  return tasks.concat((draft.queuedEvents||[]).map(function(item,index){return {kind:'event',item:item,index:index};}),
    ((draft.milestoneDraft||{}).items||[]).map(function(item,index){return {kind:'milestone',item:item,index:index};}));
}

function key(entry){return entry.kind+':'+String(entry.item.id||'');}

function date(entry){
  if(entry.kind!=='task')return String(entry.item.date||'');
  var schedule=entry.item.schedule||{};
  return String(schedule.rangeStart||schedule.fixedAt||schedule.deadline||schedule.rangeEnd||'');
}

function predecessor(entry){
  if(entry.item.planDependencyId)return String(entry.item.planDependencyId);
  if(entry.kind==='task'&&entry.item.chainWithPrevious&&entry.previous)return key(entry.previous);
  return '';
}

function validate(draft){
  var list=items(draft),byKey={},visiting={},visited={};
  list.forEach(function(entry){
    var id=key(entry);
    if(!entry.item.id||byKey[id])throw new Error('Planeintraege benoetigen eindeutige IDs.');
    byKey[id]=entry;
  });
  function visit(entry){
    var id=key(entry),dependency=predecessor(entry);
    if(visiting[id])throw new Error('Zirkulaere Abhaengigkeit im Plan.');
    if(visited[id])return;
    visiting[id]=true;
    if(dependency){
      if(!byKey[dependency])throw new Error('Ein Vorgaenger ist nicht mehr vorhanden.');
      visit(byKey[dependency]);
    }
    visiting[id]=false;
    visited[id]=true;
  }
  list.forEach(visit);
}

function scheduleSuggestions(draft,suggestions){
  var next=JSON.parse(JSON.stringify(draft)),list=items(next),byKey={},candidates={};
  validate(next);
  list.forEach(function(entry){byKey[key(entry)]=entry;});
  (Array.isArray(suggestions)?suggestions:[]).forEach(function(suggestion){
    var id=String(suggestion&&suggestion.id||''),value=String(suggestion&&suggestion.date||'');
    if(byKey[id]&&byKey[id].kind==='task'&&!date(byKey[id])&&!isNaN(dateNumber(value))&&!candidates[id])candidates[id]=value;
  });
  var changed=true;
  while(changed){
    changed=false;
    Object.keys(candidates).forEach(function(id){
      var parent=byKey[predecessor(byKey[id])];
      if(parent){
        var parentDate=parent.kind==='task'&&parent.item.schedule&&parent.item.schedule.rangeEnd||date(parent)||candidates[key(parent)];
        if(!parentDate||isNaN(dateNumber(parentDate))||candidates[id]<parentDate){delete candidates[id];changed=true;return;}
      }
      var conflicts=list.some(function(child){
        var childDate=date(child);
        return predecessor(child)===id&&childDate&&!isNaN(dateNumber(childDate))&&candidates[id]>childDate;
      });
      if(conflicts){delete candidates[id];changed=true;}
    });
  }
  Object.keys(candidates).forEach(function(id){
    var task=byKey[id].item;
    task.schedule={mode:'fixed',deadline:'',fixedAt:candidates[id],rangeStart:'',rangeEnd:''};
  });
  return {draft:next,affected:Object.keys(candidates)};
}

function shift(draft,targetKey,newDate){
  var next=JSON.parse(JSON.stringify(draft));
  validate(next);
  var list=items(next),byKey={};
  list.forEach(function(entry){
    var id=key(entry);
    if(!entry.item.id||byKey[id])throw new Error('Planeintraege benoetigen eindeutige IDs.');
    byKey[id]=entry;
  });
  var target=byKey[targetKey];
  if(!target)throw new Error('Planeintrag nicht gefunden.');
  if(isNaN(dateNumber(newDate)))throw new Error('Bitte ein gueltiges Datum auswaehlen.');
  var original=date(target),oldNumber=dateNumber(original);
  var days=isNaN(oldNumber)?0:Math.round((dateNumber(newDate)-oldNumber)/86400000);
  var affected=[],undated=[],visiting={},visited={};

  function visit(entry){
    var id=key(entry);
    if(visiting[id])throw new Error('Zirkulaere Abhaengigkeit im Plan.');
    if(visited[id])return;
    visiting[id]=true;
    if(id===targetKey||days){
      if(entry.kind==='task'){
        var schedule=entry.item.schedule||(entry.item.schedule={mode:'fixed'});
        var fields=['deadline','fixedAt','rangeStart','rangeEnd'];
        var hasDate=fields.some(function(field){return !isNaN(dateNumber(schedule[field]));});
        if(id===targetKey&&!hasDate){schedule.mode='fixed';schedule.fixedAt=newDate;}
        else if(hasDate)fields.forEach(function(field){if(schedule[field])schedule[field]=addDays(schedule[field],days);});
        else undated.push(id);
      }else if(!isNaN(dateNumber(entry.item.date))){
        entry.item.date=addDays(entry.item.date,days);
        if(entry.item.startDate)entry.item.startDate=addDays(entry.item.startDate,days);
      }else if(id===targetKey){entry.item.date=newDate;if(entry.item.startDate)entry.item.startDate=newDate;}
      else undated.push(id);
      affected.push(id);
    }
    list.forEach(function(child){if(predecessor(child)===id)visit(child);});
    visiting[id]=false;
    visited[id]=true;
  }
  visit(target);
  return {draft:next,affected:affected,undated:undated,days:days};
}

root.StartPlanLogic={items:items,key:key,date:date,predecessor:predecessor,shift:shift,addDays:addDays,validate:validate,scheduleSuggestions:scheduleSuggestions};
})(typeof window!=='undefined'?window:globalThis);