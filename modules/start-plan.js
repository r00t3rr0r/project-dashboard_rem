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

function assignees(task){
  return (Array.isArray(task&&task.assigneeIds)?task.assigneeIds:[]).concat(task&&task.assigneeId||[]).map(String).filter(function(id,index,list){return id&&list.indexOf(id)===index;});
}

function recordedTime(tasks,from,to,employeeId){
  var minutes=0,ambiguous=0;
  (Array.isArray(tasks)?tasks:[]).forEach(function(task){
    var ids=assignees(task),tracking=task&&task.timeTracking||{},days=tracking.minutesByDate||{};
    var unassigned=employeeId==='__unassigned__';
    if(unassigned&&ids.length)return;
    if(employeeId&&!unassigned&&ids.indexOf(employeeId)===-1)return;
    var total=Object.keys(days).filter(function(value){return value>=from&&value<=to;}).reduce(function(sum,value){return sum+Math.max(0,Number(days[value])||0);},0);
    if(employeeId&&!unassigned&&ids.length!==1){if(total)ambiguous++;return;}
    minutes+=total;
  });
  return {minutes:minutes,ambiguous:ambiguous};
}

function aiCapacityContext(draft,calendarEvents,existingTasks,employees,from,dailyHours){
  var to=addDays(from,90),analysis=resourceInsights(draft,calendarEvents,existingTasks,from,to,dailyHours);
  var profiles=Array.isArray(employees)?employees:[],ids=profiles.map(function(employee){return String(employee&&employee.id||'');}).concat(Object.keys(analysis.resources)).filter(function(id,index,list){return id&&list.indexOf(id)===index;});
  var references={},members=ids.map(function(id,index){
    var code='M'+(index+1),resource=analysis.resources[id]||{days:{}},profile=profiles.find(function(employee){return String(employee&&employee.id||'')===id;});
    references[id]=code;
    return {id:code,availabilityUnknown:!!resource.unknownUnscheduled||/^(urlaub|krank|abwesend)$/i.test(String(profile&&profile.availability||'').trim()),
      days:Object.keys(resource.days).sort().map(function(value){var day=resource.days[value];return {date:value,freeHours:day.absent||day.unknownEvents?0:Math.max(0,Math.round((analysis.dailyHours-day.taskHours-day.meetingHours)*100)/100)};})};
  });
  return {from:from,to:to,dailyHours:analysis.dailyHours,references:references,members:members};
}

function resourceInsights(draft,calendarEvents,existingTasks,from,to,dailyHours){
  var start=dateNumber(from),end=dateNumber(to);
  if(isNaN(start)||isNaN(end)||end<start||end-start>366*86400000)throw new Error('Ungueltiger Auswertungszeitraum.');
  var resources={},unassigned=[],unestimated=[];
  function dayFor(id,value){
    if(!resources[id])resources[id]={days:{},taskIds:{}};
    if(!resources[id].days[value])resources[id].days[value]={taskHours:0,meetingHours:0,absent:false,unknownEvents:0,tasks:[]};
    return resources[id].days[value];
  }
  function daysBetween(first,last){
    var days=[],firstNumber=dateNumber(first),lastNumber=dateNumber(last);
    if(isNaN(firstNumber)||isNaN(lastNumber)||lastNumber<firstNumber)return days;
    for(var current=Math.max(firstNumber,start);current<=Math.min(lastNumber,end);current+=86400000){
      var weekday=new Date(current).getUTCDay();
      if(weekday!==0&&weekday!==6)days.push(new Date(current).toISOString().slice(0,10));
    }
    return days;
  }
  function workdayCount(first,last){
    var firstNumber=dateNumber(first),lastNumber=dateNumber(last);
    if(isNaN(firstNumber)||isNaN(lastNumber)||lastNumber<firstNumber)return 0;
    var span=Math.floor((lastNumber-firstNumber)/86400000)+1,count=Math.floor(span/7)*5;
    for(var offset=0;offset<span%7;offset++){
      var weekday=new Date(firstNumber+offset*86400000).getUTCDay();
      if(weekday!==0&&weekday!==6)count++;
    }
    return count;
  }
  var planned=(draft.queuedTasks||[]).map(function(task){return {task:task,id:'task:'+task.id};});
  var active=(Array.isArray(existingTasks)?existingTasks:[]).filter(function(task){return task&&task.status!=='done';}).map(function(task){return {task:task,id:'existing:'+task.id};});
  planned.concat(active).forEach(function(entry){
    var task=entry.task||{},ids=assignees(task),schedule=task.schedule||{};
    var first=String(schedule.rangeStart||schedule.fixedAt||schedule.deadline||schedule.rangeEnd||''),last=String(schedule.rangeEnd||first);
    var workdays=daysBetween(first,last),totalWorkdays=workdayCount(first,last),effort=Math.max(0,Number(task.effortHours)||0);
    var subtaskIds=(Array.isArray(task.subtasks)?task.subtasks:[]).map(function(subtask){return subtask&&subtask.assigneeId?String(subtask.assigneeId):'';}).filter(function(id,index,list){return id&&list.indexOf(id)===index;});
    subtaskIds.filter(function(id){return ids.indexOf(id)===-1;}).forEach(function(id){
      workdays.forEach(function(value){if(value>=from&&value<=to){var day=dayFor(id,value);day.unknownEvents++;day.tasks.push(entry.id);}});
    });
    if(!totalWorkdays&&active.indexOf(entry)!==-1&&task.status==='in-progress')ids.concat(subtaskIds).filter(function(id,index,list){return list.indexOf(id)===index;}).forEach(function(id){dayFor(id,from);resources[id].unknownUnscheduled=true;});
    if(!ids.length){if(planned.indexOf(entry)!==-1)unassigned.push(entry.id);return;}
    if(!effort){
      if(planned.indexOf(entry)!==-1)unestimated.push(entry.id);
      ids.forEach(function(id){workdays.forEach(function(value){if(value>=from&&value<=to)dayFor(id,value).unknownEvents++;});});
      return;
    }
    if(!workdays.length)return;
    var hours=effort/(totalWorkdays*ids.length);
    ids.forEach(function(id){
      workdays.forEach(function(value){
        if(value<from||value>to)return;
        var day=dayFor(id,value);day.taskHours+=hours;day.tasks.push(entry.id);resources[id].taskIds[entry.id]=true;
      });
    });
  });
  (Array.isArray(calendarEvents)?calendarEvents:[]).concat(draft.queuedEvents||[]).forEach(function(event){
    if(!event||event.source==='task'||event.type==='home-office')return;
    var absent=event.type==='sick'||(event.type==='holiday'&&event.employeeStatus===true);
    var ids=(Array.isArray(event.attendeeIds)?event.attendeeIds:Array.isArray(event.attendees)?event.attendees:[]).concat(event.attendeeId||[]).map(String).filter(function(id,index,list){return id&&list.indexOf(id)===index&&(absent||!(event.responses&&event.responses[id]&&event.responses[id].status==='declined'));});
    var first=String(event.date||event.startDate||'').slice(0,10),last=String(event.endDate||first).slice(0,10);
    var firstTime=/^\d{2}:\d{2}$/.test(event.startTime||'')?event.startTime.split(':').map(Number):null;
    var lastTime=/^\d{2}:\d{2}$/.test(event.endTime||'')?event.endTime.split(':').map(Number):null;
    var hours=firstTime&&lastTime?Math.max(0,(lastTime[0]*60+lastTime[1]-firstTime[0]*60-firstTime[1])/60):0;
    daysBetween(first,last).forEach(function(value){
      if(value<from||value>to)return;
      ids.forEach(function(id){var day=dayFor(id,value);if(absent)day.absent=true;else if(hours&&first===last)day.meetingHours+=hours;else day.unknownEvents++;});
    });
  });
  return {resources:resources,unassigned:unassigned,unestimated:unestimated,dailyHours:Number(dailyHours)>0?Number(dailyHours):8};
}

function parallelSchedule(draft,calendarEvents,existingTasks,employeeIds,startDate,dailyHours){
  var next=JSON.parse(JSON.stringify(draft)),start=dateNumber(startDate),hours=Number(dailyHours);
  if(isNaN(start)||!isFinite(hours)||hours<=0||hours>24)throw new Error('Bitte ein gueltiges Startdatum und 0 bis 24 Arbeitsstunden pro Tag angeben.');
  validate(next);
  var selected=(Array.isArray(employeeIds)?employeeIds:[]).map(String).filter(function(id,index,list){return id&&list.indexOf(id)===index;});
  if(!selected.length)throw new Error('Bitte mindestens einen Mitarbeiter auswaehlen.');
  var horizon=addDays(startDate,365),insights=resourceInsights(next,calendarEvents,existingTasks,startDate,horizon,hours);
  var all=items(next),byKey={},pending=[],affected=[],skipped=[];
  all.forEach(function(entry){byKey[key(entry)]=entry;if(entry.kind==='task'&&!date(entry))pending.push(entry);});
  function workday(value){var weekday=new Date(dateNumber(value)).getUTCDay();return weekday!==0&&weekday!==6;}
  function dayFor(id,value){
    if(!insights.resources[id])insights.resources[id]={days:{},taskIds:{}};
    if(!insights.resources[id].days[value])insights.resources[id].days[value]={taskHours:0,meetingHours:0,absent:false,unknownEvents:0,tasks:[]};
    return insights.resources[id].days[value];
  }
  function candidate(ids,earliest,effort,latest){
    var cursor=earliest;
    while(cursor<=horizon&&(!latest||cursor<=latest)){
      if(!workday(cursor)){cursor=addDays(cursor,1);continue;}
      var sequence=[],end=cursor,minimumAvailable=hours;
      while(end<=horizon&&(!latest||end<=latest)&&sequence.length<260){
        if(workday(end)){
          var canUse=ids.every(function(id){var day=dayFor(id,end);return !day.absent&&!day.unknownEvents&&day.taskHours+day.meetingHours<hours-1e-8;});
          if(!canUse)break;
          ids.forEach(function(id){var day=dayFor(id,end);minimumAvailable=Math.min(minimumAvailable,hours-day.taskHours-day.meetingHours);});
          sequence.push(end);
          var share=effort/(sequence.length*ids.length);
          if(share<=minimumAvailable+1e-8)return {start:cursor,end:end,days:sequence.slice(),share:share,ids:ids.slice()};
        }
        end=addDays(end,1);
      }
      cursor=addDays(cursor,1);
    }
    return null;
  }
  var progress=true;
  while(pending.length&&progress){
    progress=false;
    for(var index=0;index<pending.length;index++){
      var entry=pending[index],task=entry.item,dependency=byKey[predecessor(entry)],parentDate=dependency&&(dependency.item.schedule&&dependency.item.schedule.rangeEnd||date(dependency));
      if(dependency&&!parentDate)continue;
      var effort=Number(task.effortHours)||0;
      if(effort<=0){skipped.push({id:key(entry),reason:'Aufwand fehlt'});pending.splice(index--,1);progress=true;continue;}
      var assigned=assignees(task),subtaskIds=(Array.isArray(task.subtasks)?task.subtasks:[]).map(function(subtask){return subtask&&subtask.assigneeId?String(subtask.assigneeId):'';}).filter(function(id,pos,list){return id&&list.indexOf(id)===pos;});
      if(subtaskIds.some(function(id){return assigned.indexOf(id)===-1;})){skipped.push({id:key(entry),reason:'Zuweisung der Teilaufgaben gesondert pruefen'});pending.splice(index--,1);progress=true;continue;}
      var required=assigned;
      if(required.some(function(id){return selected.indexOf(id)===-1;})){skipped.push({id:key(entry),reason:'Zugewiesene Mitarbeiter nicht ausgewaehlt'});pending.splice(index--,1);progress=true;continue;}
      var earliest=parentDate&&parentDate>=startDate?addDays(parentDate,1):startDate;
      var childDates=all.filter(function(child){return predecessor(child)===key(entry)&&!!date(child);}).map(date).sort();
      var latest=childDates.length?addDays(childDates[0],-1):'';
      var groups=(required.length?[required]:selected.map(function(id){return [id];})).filter(function(group){return group.every(function(id){return !(insights.resources[id]&&insights.resources[id].unknownUnscheduled);});});
      var choices=groups.map(function(group){return candidate(group,earliest,effort,latest);}).filter(Boolean).sort(function(a,b){return a.end.localeCompare(b.end)||a.start.localeCompare(b.start)||a.ids.join().localeCompare(b.ids.join());});
      if(!choices.length){skipped.push({id:key(entry),reason:'Keine passende freie Kapazitaet im Planungszeitraum'});pending.splice(index--,1);progress=true;continue;}
      var choice=choices[0];
      task.assigneeIds=choice.ids.slice();task.assigneeId=choice.ids[0];
      task.schedule=choice.start===choice.end?{mode:'fixed',fixedAt:choice.start,deadline:'',rangeStart:'',rangeEnd:''}:{mode:'range',fixedAt:'',deadline:'',rangeStart:choice.start,rangeEnd:choice.end};
      choice.ids.forEach(function(id){choice.days.forEach(function(value){dayFor(id,value).taskHours+=choice.share;});});
      affected.push(key(entry));pending.splice(index--,1);progress=true;
    }
  }
  pending.forEach(function(entry){skipped.push({id:key(entry),reason:'Vorgaenger ist nicht terminiert'});});
  return {draft:next,affected:affected,skipped:skipped};
}

function conflictsFor(draft,calendarEvents,existingTasks,entryIds,dailyHours){
  var targets=(Array.isArray(entryIds)?entryIds:[]),list=items(draft),entries=list.filter(function(entry){return entry.kind==='task'&&targets.indexOf(key(entry))!==-1;});
  var dates=entries.map(function(entry){return [date(entry),entry.item.schedule&&entry.item.schedule.rangeEnd||date(entry)];}).reduce(function(all,pair){return all.concat(pair);},[]).filter(function(value){return !isNaN(dateNumber(value));}).sort();
  var warnings=[];
  if(!dates.length)return warnings;
  if(dateNumber(dates[dates.length-1])-dateNumber(dates[0])>366*86400000)return ['Zeitraum fuer Kapazitaetspruefung zu gross.'];
  var analysis=resourceInsights(draft,calendarEvents,existingTasks,dates[0],dates[dates.length-1],dailyHours);
  entries.forEach(function(entry){
    var title=String(entry.item.title||'Aufgabe'),assigned=assignees(entry.item);
    var ids=assigned.concat((Array.isArray(entry.item.subtasks)?entry.item.subtasks:[]).map(function(subtask){return subtask&&subtask.assigneeId?String(subtask.assigneeId):'';})).filter(function(id,index,list){return id&&list.indexOf(id)===index;});
    if(!assigned.length)warnings.push(title+': kein Mitarbeiter für die Hauptaufgabe zugewiesen.');
    if(!(Number(entry.item.effortHours)>0))warnings.push(title+': Aufwand fehlt.');
    var first=date(entry),last=entry.item.schedule&&entry.item.schedule.rangeEnd||first;
    if(first===last&&!isNaN(dateNumber(first))&&[0,6].indexOf(new Date(dateNumber(first)).getUTCDay())!==-1)warnings.push(title+': Termin liegt am Wochenende.');
    ids.forEach(function(id){
      var resource=analysis.resources[id];if(!resource)return;
      if(resource.unknownUnscheduled)warnings.push(title+': laufende Aufgabe ohne bekannten Zeitraum.');
      Object.keys(resource.days).forEach(function(value){
        var day=resource.days[value];if(day.tasks.indexOf(key(entry))===-1)return;
        if(day.absent)warnings.push(title+': Mitarbeiter am '+value+' abwesend.');
        else if(day.unknownEvents)warnings.push(title+': Belegung ohne bekannte Dauer am '+value+'.');
        else if(day.taskHours+day.meetingHours>analysis.dailyHours+1e-8)warnings.push(title+': geschaetzte Tageskapazitaet am '+value+' ueberschritten.');
      });
    });
  });
  return warnings.filter(function(warning,index){return warnings.indexOf(warning)===index;});
}

function dependencyRisks(draft){
  var list=items(draft),children={};
  list.forEach(function(entry){var parent=predecessor(entry);if(parent){if(!children[parent])children[parent]=[];children[parent].push(key(entry));}});
  return list.filter(function(entry){return entry.kind==='task'&&assignees(entry.item).length===1&&(children[key(entry)]||[]).length;}).map(function(entry){
    var visited={},queue=(children[key(entry)]||[]).slice(),id=key(entry);
    visited[id]=true;
    for(var index=0;index<queue.length;index++){
      var child=queue[index];if(visited[child])continue;
      visited[child]=true;queue=queue.concat(children[child]||[]);
    }
    return {id:id,assigneeId:assignees(entry.item)[0],successors:Object.keys(visited).length-1};
  });
}

function scheduleSuggestions(draft,suggestions){
  var next=JSON.parse(JSON.stringify(draft)),list=items(next),byKey={},candidates={};
  validate(next);
  list.forEach(function(entry){byKey[key(entry)]=entry;});
  (Array.isArray(suggestions)?suggestions:[]).forEach(function(suggestion){
    var id=String(suggestion&&suggestion.id||''),value=String(suggestion&&suggestion.date||'');
    var number=dateNumber(value),weekday=isNaN(number)?-1:new Date(number).getUTCDay();
    if(byKey[id]&&byKey[id].kind==='task'&&!date(byKey[id])&&weekday>0&&weekday<6&&!candidates[id])candidates[id]=value;
  });
  var changed=true;
  while(changed){
    changed=false;
    Object.keys(candidates).forEach(function(id){
      var parent=byKey[predecessor(byKey[id])];
      if(parent){
        var parentDate=parent.kind==='task'&&parent.item.schedule&&parent.item.schedule.rangeEnd||date(parent)||candidates[key(parent)];
        if(!parentDate||isNaN(dateNumber(parentDate))||candidates[id]<=parentDate){delete candidates[id];changed=true;return;}
      }
      var conflicts=list.some(function(child){
        var childDate=date(child);
        return predecessor(child)===id&&childDate&&!isNaN(dateNumber(childDate))&&candidates[id]>=childDate;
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

root.StartPlanLogic={items:items,key:key,date:date,predecessor:predecessor,shift:shift,addDays:addDays,validate:validate,scheduleSuggestions:scheduleSuggestions,assignees:assignees,resourceInsights:resourceInsights,parallelSchedule:parallelSchedule,conflictsFor:conflictsFor,recordedTime:recordedTime,aiCapacityContext:aiCapacityContext,dependencyRisks:dependencyRisks};
})(typeof window!=='undefined'?window:globalThis);