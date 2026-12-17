(function(){'use strict';

var logic=window.StartPlanLogic;
var labels={task:'Aufgabe',event:'Termin',milestone:'Meilenstein'};

function escapeHtml(value){
  return String(value==null?'':value).replace(/[&<>"']/g,function(char){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char];});
}
function clone(value){return JSON.parse(JSON.stringify(value));}
function today(){var value=new Date();return value.getFullYear()+'-'+String(value.getMonth()+1).padStart(2,'0')+'-'+String(value.getDate()).padStart(2,'0');}
function formatDate(value){return value?new Date(value+'T12:00:00').toLocaleDateString('de-DE',{day:'2-digit',month:'2-digit',year:'numeric'}):'Ohne Datum';}
function makeId(){return window.DataLayer.generateId?window.DataLayer.generateId():'plan_'+Date.now().toString(36)+Math.random().toString(36).slice(2,9);}
function employeeOptions(employees,selected){
  var found=employees.some(function(employee){return String(employee.id)===String(selected||'');});
  return '<option value="">Nicht zugewiesen</option>'+(selected&&!found?'<option value="'+escapeHtml(selected)+'" selected>Unbekannter Mitarbeiter ('+escapeHtml(selected)+')</option>':'')+employees.map(function(employee){return '<option value="'+escapeHtml(employee.id)+'"'+(String(employee.id)===String(selected||'')?' selected':'')+'>'+escapeHtml(employee.name||employee.displayName||employee.id)+'</option>';}).join('');
}
function subtaskRow(subtask,index,employees){
  var item=typeof subtask==='string'?{title:subtask}:subtask||{};
  return '<div class="start-plan-subtask" data-plan-subtask data-source-index="'+escapeHtml(index)+'" data-subtask-id="'+escapeHtml(item.id||makeId())+'">'
    +'<div class="start-plan-subtask-top"><label class="start-plan-check"><input type="checkbox" data-subtask-completed'+(item.completed?' checked':'')+'> Erledigt</label><button type="button" class="start-plan-icon" data-action="remove-subtask" title="Teilaufgabe entfernen" aria-label="Teilaufgabe entfernen"><span class="material-symbols-rounded">delete</span></button></div>'
    +'<label>Teilaufgabe<input type="text" data-subtask-title value="'+escapeHtml(item.title||item.text||'')+'"></label>'
    +'<label>Mitarbeiter<select data-subtask-assignee>'+employeeOptions(employees,item.assigneeId||'')+'</select></label></div>';
}
function noteRow(note,index){
  var item=typeof note==='string'?{text:note}:note||{};
  return '<div class="start-plan-note" data-plan-note data-source-index="'+escapeHtml(index)+'" data-note-id="'+escapeHtml(item.id||makeId())+'"><label>Notiz<textarea rows="2" data-note-text>'+escapeHtml(item.text||'')+'</textarea></label><button type="button" class="start-plan-icon" data-action="remove-note" title="Notiz entfernen" aria-label="Notiz entfernen"><span class="material-symbols-rounded">delete</span></button></div>';
}

function open(projectId,options){
  options=options||{};
  var project=window.DataLayer.getProjectById(projectId);
  if(!project||!logic)return;
  var projectStatus=String(project.status||''),projectStartDate=String(project.startDate||'');
  var old=document.querySelector('.start-plan-dialog');
  if(old){old.close();old.remove();}
  var baseline=JSON.stringify(project.executionPlanDraft||null);
  var draft=clone(project.executionPlanDraft||{});
  draft.queuedTasks=Array.isArray(draft.queuedTasks)?draft.queuedTasks:[];
  draft.queuedEvents=Array.isArray(draft.queuedEvents)?draft.queuedEvents:[];
  draft.milestoneDraft=draft.milestoneDraft||{status:'idle',items:[],summaryMarkdown:'',generatedAt:''};
  draft.milestoneDraft.items=Array.isArray(draft.milestoneDraft.items)?draft.milestoneDraft.items:[];
  logic.items(draft).forEach(function(entry){if(!entry.item.id)entry.item.id=makeId();});
  var selected='',view='timeline',month=today().slice(0,7)+'-01',pending=null,dirty=false,calendar=null,externalDraggable=null,busy=false;
  var dialog=document.createElement('dialog');
  dialog.className='start-plan-dialog';
  dialog.setAttribute('aria-label','Startvorlage planen');
  dialog.innerHTML='<div class="start-plan-shell">'
    +'<header class="start-plan-header"><div><span class="start-plan-kicker">PROJEKTPLANUNG</span><h2>'+escapeHtml(project.title||project.name||'Projekt')+'</h2><p>Startvorlage <span aria-hidden="true"> / </span> Planung</p></div><button type="button" class="start-plan-icon" data-action="close" title="Schließen" aria-label="Schließen"><span class="material-symbols-rounded">close</span></button></header>'
    +'<div class="start-plan-toolbar"><div class="start-plan-view-switch" role="group" aria-label="Ansicht"><button type="button" data-action="timeline" aria-pressed="true"><span class="material-symbols-rounded">view_timeline</span> Zeitstrahl</button><button type="button" data-action="calendar" aria-pressed="false"><span class="material-symbols-rounded">calendar_month</span> Kalender</button></div><div class="start-plan-toolbar-actions"><button type="button" class="btn btn-secondary" data-action="new-task">+ Aufgabe</button><button type="button" class="btn btn-secondary" data-action="new-event">+ Termin</button><button type="button" class="btn btn-secondary" data-action="new-milestone">+ Meilenstein</button><button type="button" class="btn btn-secondary" data-action="ai-schedule"><span class="material-symbols-rounded">auto_awesome</span> KI-Terminierung</button><button type="button" class="btn btn-primary" data-action="ai"><span class="material-symbols-rounded">auto_awesome</span> KI-Meilensteine</button></div></div>'
    +'<div class="start-plan-stats" aria-live="polite"></div><div class="start-plan-notice" role="status" aria-live="polite"></div>'
    +'<div class="start-plan-body"><section class="start-plan-main"><div class="start-plan-period"><div><h3 class="start-plan-view-title">Zeitstrahl</h3><span class="start-plan-month"></span></div><div class="start-plan-period-actions"><button type="button" class="start-plan-icon" data-action="previous" aria-label="Vorheriger Monat" title="Vorheriger Monat"><span class="material-symbols-rounded">chevron_left</span></button><button type="button" class="btn btn-secondary" data-action="today">Heute</button><button type="button" class="start-plan-icon" data-action="next" aria-label="Nächster Monat" title="Nächster Monat"><span class="material-symbols-rounded">chevron_right</span></button></div></div><div class="start-plan-visual"></div><div class="start-plan-unscheduled"></div></section><aside class="start-plan-inspector" aria-label="Eintrag bearbeiten"></aside></div>'
    +'<div class="start-plan-preview" hidden></div></div>';
  document.body.appendChild(dialog);
  dialog.showModal();
  var visual=dialog.querySelector('.start-plan-visual');
  var inspector=dialog.querySelector('.start-plan-inspector');
  var notice=dialog.querySelector('.start-plan-notice');
  var preview=dialog.querySelector('.start-plan-preview');

  function message(text,isError){notice.textContent=text||'';notice.classList.toggle('is-error',!!isError);}
  function find(id,source){return logic.items(source||draft).find(function(entry){return logic.key(entry)===id;});}
  function persist(next){
    var fresh=window.DataLayer.getProjectById(projectId);
    if(!fresh)throw new Error('Das Projekt ist nicht mehr vorhanden.');
    if(String(fresh.status||'')!==projectStatus||String(fresh.startDate||'')!==projectStartDate)throw new Error('Der Projektstatus hat sich geändert. Bitte Planung erneut öffnen.');
    if(window.AuthManager&&typeof window.AuthManager.canEditProject==='function'&&!window.AuthManager.canEditProject(fresh))throw new Error('Die Berechtigung zur Bearbeitung fehlt.');
    if(JSON.stringify(fresh.executionPlanDraft||null)!==baseline)throw new Error('Die Startvorlage wurde zwischenzeitlich geändert. Bitte Planung schließen und erneut öffnen.');
    logic.validate(next);
    next.updatedAt=new Date().toISOString();
    next.status=(next.queuedTasks.length||next.queuedEvents.length||next.milestoneDraft.items.length)?'queued':'empty';
    var updated=clone(fresh);
    updated.executionPlanDraft=next;
    if(!window.DataLayer.updateProject(updated))throw new Error('Die Startvorlage konnte nicht gespeichert werden.');
    draft=clone(window.DataLayer.getProjectById(projectId).executionPlanDraft);
    baseline=JSON.stringify(draft);
    dirty=false;
  }
  function monthStep(delta){var date=new Date(month+'T12:00:00');date.setMonth(date.getMonth()+delta);month=date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-01';}
  function monthLabel(){return new Date(month+'T12:00:00').toLocaleDateString('de-DE',{month:'long',year:'numeric'});}
  function itemButton(entry,span){return '<button type="button" class="start-plan-item is-'+entry.kind+'" data-select="'+escapeHtml(logic.key(entry))+'"'+(view==='timeline'?' draggable="true"':'')+(span?' style="--plan-span:'+span+'"':'')+' title="'+escapeHtml(entry.item.title||'Ohne Titel')+'"><span>'+escapeHtml(entry.item.title||'Ohne Titel')+'</span></button>';}
  function renderStats(){
    var entries=logic.items(draft),undated=entries.filter(function(entry){return !logic.date(entry);}).length;
    dialog.querySelector('.start-plan-stats').innerHTML='<span><strong>'+draft.queuedTasks.length+'</strong> Aufgaben</span><span><strong>'+draft.queuedEvents.length+'</strong> Termine</span><span><strong>'+draft.milestoneDraft.items.length+'</strong> Meilensteine</span><span><strong>'+undated+'</strong> ohne Datum</span>';
  }
  function renderTimeline(){
    if(calendar){calendar.destroy();calendar=null;}
    var year=Number(month.slice(0,4)),monthIndex=Number(month.slice(5,7))-1;
    var count=new Date(year,monthIndex+1,0).getDate(),days=[];
    for(var day=1;day<=count;day++)days.push(month.slice(0,8)+String(day).padStart(2,'0'));
    var entries=logic.items(draft).filter(function(entry){return !!logic.date(entry);});
    var html='<div class="start-plan-timeline"><div class="start-plan-timeline-grid" style="--plan-days:'+count+'"><div class="start-plan-timeline-label start-plan-timeline-head">Eintrag</div>';
    days.forEach(function(value){html+='<div class="start-plan-day-head'+(value===today()?' is-today':'')+'">'+Number(value.slice(-2))+'<small>'+new Date(value+'T12:00:00').toLocaleDateString('de-DE',{weekday:'short'})+'</small></div>';});
    if(!entries.length)html+='<div class="start-plan-empty-row">Noch keine terminierten Einträge.</div>';
    entries.forEach(function(entry){
      var first=logic.date(entry),end=entry.kind==='task'&&entry.item.schedule&&entry.item.schedule.rangeEnd||first;
      var visibleDays=days.filter(function(value){return value>=first&&value<=end;});
      html+='<div class="start-plan-timeline-label"><span class="start-plan-kind is-'+entry.kind+'">'+escapeHtml(labels[entry.kind])+'</span><button type="button" data-select="'+escapeHtml(logic.key(entry))+'">'+escapeHtml(entry.item.title||'Ohne Titel')+'</button></div>';
      days.forEach(function(value){
        var inside=value>=first&&value<=end;
        html+='<div class="start-plan-day-cell'+(value===today()?' is-today':'')+'" data-drop-date="'+value+'">'+(inside&&value===visibleDays[0]?itemButton(entry,visibleDays.length):'')+'</div>';
      });
    });
    visual.innerHTML=html+'</div></div>';
  }
  function renderCalendar(){
    if(calendar){calendar.destroy();calendar=null;}
    visual.innerHTML='<div class="start-plan-calendar"></div>';
    if(!window.FullCalendar){visual.innerHTML='<p class="start-plan-empty-row">Kalender konnte nicht geladen werden. Der Zeitstrahl bleibt verfügbar.</p>';return;}
    calendar=new window.FullCalendar.Calendar(visual.querySelector('.start-plan-calendar'),{
      initialView:'dayGridMonth',initialDate:month,locale:'de',firstDay:1,headerToolbar:false,height:'auto',editable:true,droppable:true,eventDurationEditable:false,dayMaxEvents:true,
      events:logic.items(draft).filter(function(entry){return !!logic.date(entry);}).map(function(entry){
        var end=entry.kind==='task'&&entry.item.schedule&&entry.item.schedule.rangeEnd;
        return {id:logic.key(entry),title:entry.item.title||'Ohne Titel',start:logic.date(entry),end:end?logic.addDays(end,1):undefined,allDay:true,classNames:['is-'+entry.kind]};
      }),
      eventClick:function(info){info.jsEvent.preventDefault();select(info.event.id);},
      eventReceive:function(info){var key=info.event.id,date=info.event.startStr.slice(0,10);info.event.remove();proposeMove(key,date);},
      eventDrop:function(info){var key=info.event.id,date=info.event.startStr.slice(0,10);info.revert();proposeMove(key,date);}
    });
    calendar.render();
  }
  function renderUnscheduled(){
    var entries=logic.items(draft).filter(function(entry){return !logic.date(entry);});
    dialog.querySelector('.start-plan-unscheduled').innerHTML='<h4>Ohne Termin <span>'+entries.length+'</span></h4>'+(entries.length?'<div class="start-plan-unscheduled-list">'+entries.map(itemButton).join('')+'</div>':'<p>Alle Einträge sind terminiert.</p>');
    if(externalDraggable){externalDraggable.destroy();externalDraggable=null;}
    var list=dialog.querySelector('.start-plan-unscheduled-list');
    if(view==='calendar'&&list&&window.FullCalendar&&window.FullCalendar.Draggable){
      externalDraggable=new window.FullCalendar.Draggable(list,{itemSelector:'[data-select]',eventData:function(element){return {id:element.dataset.select,title:element.textContent.trim()};}});
    }
  }
  function renderInspector(){
    var entry=find(selected);
    if(!entry){inspector.innerHTML='<div class="start-plan-inspector-empty"><span class="material-symbols-rounded">edit_calendar</span><h3>Eintrag auswählen</h3><p>Aufgaben, Termine und Meilensteine</p></div>';return;}
    var item=entry.item,schedule=item.schedule||{},dependency=logic.predecessor(entry);
    var scheduleMode=['none','deadline','fixed','range','asap'].indexOf(schedule.mode)!==-1?schedule.mode:'none';
    var optionsHtml='<option value="">Kein Vorgänger</option>'+logic.items(draft).filter(function(other){return logic.key(other)!==selected;}).map(function(other){var id=logic.key(other);return '<option value="'+escapeHtml(id)+'"'+(dependency===id?' selected':'')+'>'+escapeHtml(labels[other.kind]+': '+(other.item.title||'Ohne Titel'))+'</option>';}).join('');
    var employees=window.DataLayer.getEmployees?window.DataLayer.getEmployees():[];
    var assigned=(Array.isArray(item.assigneeIds)?item.assigneeIds:[]).concat(item.assigneeId||[]).map(String).filter(function(id,index,list){return id&&list.indexOf(id)===index;});
    var employeeChoices=employees.map(function(employee){return {id:String(employee.id),name:employee.name||employee.displayName||employee.id};});
    assigned.forEach(function(id){if(!employeeChoices.some(function(employee){return employee.id===id;}))employeeChoices.push({id:id,name:'Unbekannter Mitarbeiter ('+id+')'});});
    var employeeChecks=employeeChoices.map(function(employee){return '<label class="start-plan-check"><input type="checkbox" name="assignees" value="'+escapeHtml(employee.id)+'"'+(assigned.indexOf(employee.id)!==-1?' checked':'')+'> '+escapeHtml(employee.name)+'</label>';}).join('');
    var availableLabels=window.DataLayer.getLabels?window.DataLayer.getLabels():[];
    var selectedLabels=(Array.isArray(item.labels)?item.labels:[]).map(function(value){
      var match=availableLabels.find(function(label){return String(label.id)===String(value)||String(label.name||'').trim().toLowerCase()===String(value).trim().toLowerCase();});
      return String(match?match.id:value);
    }).filter(function(value,index,list){return value&&list.indexOf(value)===index;});
    var labelChoices=availableLabels.map(function(label){return {id:String(label.id),name:label.name||label.id};});
    selectedLabels.forEach(function(id){if(!labelChoices.some(function(label){return label.id===id;}))labelChoices.push({id:id,name:'Unbekanntes Label ('+id+')'});});
    var labelChecks=labelChoices.map(function(label){return '<label class="start-plan-check"><input type="checkbox" name="labels" value="'+escapeHtml(label.id)+'"'+(selectedLabels.indexOf(label.id)!==-1?' checked':'')+'> '+escapeHtml(label.name)+'</label>';}).join('');
    var subtasks=(Array.isArray(item.subtasks)?item.subtasks:[]).map(function(subtask,index){return subtaskRow(subtask,index,employees);}).join('');
    var notes=(Array.isArray(item.notes)?item.notes:[]).map(noteRow).join('');
    inspector.innerHTML='<div class="start-plan-inspector-head"><div><span class="start-plan-kind is-'+entry.kind+'">'+labels[entry.kind]+'</span><h3>Eintrag bearbeiten</h3></div><button type="button" class="start-plan-icon" data-action="delete" aria-label="Eintrag löschen" title="Eintrag löschen"><span class="material-symbols-rounded">delete</span></button></div>'
      +'<form class="start-plan-form"><label>Titel<input name="title" required value="'+escapeHtml(item.title||'')+'"></label><label>Beschreibung<textarea name="description" rows="3">'+escapeHtml(item.description||'')+'</textarea></label>'
      +(entry.kind==='task'?'<label>Terminlogik<select name="scheduleMode">'+['none','deadline','fixed','range','asap'].map(function(value){return '<option value="'+value+'"'+(scheduleMode===value?' selected':'')+'>'+({none:'Kein Termin',deadline:'Deadline',fixed:'Fester Termin',range:'Zeitraum',asap:'Umgehend'})[value]+'</option>';}).join('')+'</select></label>':'')
      +'<div class="start-plan-form-row"><label><span data-date-label>'+((entry.kind==='task'&&scheduleMode==='deadline')?'Frist':'Datum')+'</span><input type="date" name="date" value="'+escapeHtml(logic.date(entry))+'"></label>'+(entry.kind==='task'?'<label>Ende<input type="date" name="end" value="'+escapeHtml(schedule.rangeEnd||'')+'"></label>':'<label>Uhrzeit<input type="time" name="time" value="'+escapeHtml(item.startTime||'')+'"></label>')+'</div>'
      +(entry.kind==='task'?'<div class="start-plan-form-row"><label>Aufwand (h)<input type="number" min="0" step="0.5" name="effort" value="'+escapeHtml(item.effortHours||0)+'"></label><label>Priorität<select name="priority">'+['low','medium','high','blocker'].map(function(value){return '<option value="'+value+'"'+((item.priority||'medium')===value?' selected':'')+'>'+({low:'Niedrig',medium:'Mittel',high:'Hoch',blocker:'Blocker'})[value]+'</option>';}).join('')+'</select></label></div><label>Dringlichkeit<select name="urgency">'+['low','normal','high','critical'].map(function(value){return '<option value="'+value+'"'+((item.urgency||'normal')===value?' selected':'')+'>'+({low:'Niedrig',normal:'Normal',high:'Hoch',critical:'Kritisch'})[value]+'</option>';}).join('')+'</select></label><fieldset class="start-plan-choice-group"><legend>Mitarbeiter</legend><div class="start-plan-choices">'+(employeeChecks||'<span>Keine Mitarbeiter vorhanden</span>')+'</div></fieldset><fieldset class="start-plan-choice-group"><legend>Labels</legend><div class="start-plan-choices">'+(labelChecks||'<span>Keine Labels vorhanden</span>')+'</div></fieldset><fieldset class="start-plan-subtasks"><legend>Teilaufgaben</legend><div class="start-plan-subtask-list">'+subtasks+'</div><button type="button" class="btn btn-secondary" data-action="add-subtask"><span class="material-symbols-rounded" aria-hidden="true">add</span> Teilaufgabe</button></fieldset>':'<label>Ende<input type="time" name="endTime" value="'+escapeHtml(item.endTime||'')+'"></label>'+(entry.kind==='event'?'<label>Termintyp<select name="type">'+['meeting','deadline','release','task','other'].map(function(value){return '<option value="'+value+'"'+((item.type||'meeting')===value?' selected':'')+'>'+({meeting:'Meeting',deadline:'Frist',release:'Release',task:'Aufgabe',other:'Sonstiges'})[value]+'</option>';}).join('')+'</select></label>':''))
      +(entry.kind==='task'?'<fieldset class="start-plan-notes"><legend>Notizen</legend><div class="start-plan-note-list">'+notes+'</div><button type="button" class="btn btn-secondary" data-action="add-note"><span class="material-symbols-rounded" aria-hidden="true">add</span> Notiz</button></fieldset>':'')
      +'<label>Vorgänger<select name="dependency">'+optionsHtml+'</select></label><div class="start-plan-form-actions"><button type="button" class="btn btn-secondary" data-action="discard">Verwerfen</button><button type="submit" class="btn btn-primary">Änderungen speichern</button></div></form>';
  }
  function render(){
    renderStats();
    dialog.querySelector('.start-plan-month').textContent=monthLabel();
    dialog.querySelector('.start-plan-view-title').textContent=view==='timeline'?'Zeitstrahl':'Kalender';
    dialog.querySelector('[data-action="timeline"]').setAttribute('aria-pressed',String(view==='timeline'));
    dialog.querySelector('[data-action="calendar"]').setAttribute('aria-pressed',String(view==='calendar'));
    if(view==='calendar')renderCalendar();else renderTimeline();
    renderUnscheduled();if(!dirty)renderInspector();
  }
  function select(id){
    if(dirty&&!window.confirm('Ungespeicherte Änderungen verwerfen?'))return;
    dirty=false;selected=id;renderInspector();
  }
  function showMovePreview(result,isSuggestion){
      pending=result;
      var changed=result.affected.map(function(key){var before=find(key),after=find(key,result.draft);return '<li><span>'+escapeHtml(labels[before.kind]+': '+(before.item.title||'Ohne Titel'))+'</span><strong>'+escapeHtml(formatDate(logic.date(before)))+' → '+escapeHtml(formatDate(logic.date(after)))+'</strong></li>';}).join('');
      preview.innerHTML='<div class="start-plan-preview-box"><div class="start-plan-preview-head"><div><span class="start-plan-kicker">'+(isSuggestion?'KI-VORSCHLAG':'ÄNDERUNG PRÜFEN')+'</span><h3>'+(isSuggestion?'Terminvorschläge prüfen':'Planung verschieben')+'</h3></div><button type="button" class="start-plan-icon" data-action="cancel-move" aria-label="Abbrechen"><span class="material-symbols-rounded">close</span></button></div><ul>'+changed+'</ul>'+(result.undated&&result.undated.length?'<p>'+result.undated.length+' abhängige Einträge haben kein Datum und bleiben unterminiert.</p>':'')+(isSuggestion?'<p>Die vorgeschlagenen Daten sind keine bestätigten Zusagen.</p>':'')+'<div class="start-plan-preview-actions"><button type="button" class="btn btn-secondary" data-action="cancel-move">Abbrechen</button><button type="button" class="btn btn-primary" data-action="confirm-move">'+(isSuggestion?'Termine übernehmen':'Verschiebung übernehmen')+'</button></div></div>';
      preview.hidden=false;
  }
  function proposeMove(id,date){
    if(dirty){message('Bitte zuerst die Änderungen im Detailbereich speichern oder verwerfen.',true);return;}
    try{
      var result=logic.shift(draft,id,date);
      if(!result.days&&logic.date(find(id))===date)return;
      showMovePreview(result);
    }catch(error){message(error.message,true);}
  }
  function add(kind){
    if(dirty&&!window.confirm('Ungespeicherte Änderungen verwerfen?'))return;
    var next=clone(draft),item={id:makeId(),title:(kind==='task'?'Neue ':'Neuer ')+labels[kind],description:''};
    if(kind==='task'){item.schedule={mode:'none',deadline:'',fixedAt:'',rangeStart:'',rangeEnd:''};item.priority='medium';next.queuedTasks.push(item);}
    else if(kind==='event'){item.date='';item.type='meeting';next.queuedEvents.push(item);}
    else{item.date='';item.type='release';next.milestoneDraft.items.push(item);next.milestoneDraft.status='ready';}
    try{persist(next);selected=kind+':'+item.id;render();message('Eintrag angelegt.');}catch(error){message(error.message,true);}
  }
  function saveForm(form){
    var entry=find(selected);if(!entry)return;
    var data=new FormData(form),title=String(data.get('title')||'').trim(),date=String(data.get('date')||''),end=String(data.get('end')||'');
    var scheduleMode=String(data.get('scheduleMode')||'none');
    if(!title){message('Bitte einen Titel eingeben.',true);return;}
    if(entry.kind==='task'&&date&&logic.date(entry)&&date!==logic.date(entry)&&entry.item.schedule&&end&&end===entry.item.schedule.rangeEnd){
      var delta=Math.round((Date.parse(date+'T00:00:00Z')-Date.parse(logic.date(entry)+'T00:00:00Z'))/86400000);
      end=logic.addDays(end,delta);
    }
    if(end&&(!date||end<date)){message('Das Ende muss am oder nach dem Start liegen.',true);return;}
    if(entry.kind==='task'&&((scheduleMode==='deadline'||scheduleMode==='fixed')&&!date||scheduleMode==='range'&&(!date||!end))){message('Bitte die Daten für die gewählte Terminlogik ausfüllen.',true);return;}
    if(entry.kind!=='task'&&data.get('time')&&data.get('endTime')&&data.get('endTime')<=data.get('time')){message('Die Endzeit muss nach der Startzeit liegen.',true);return;}
    if(entry.kind==='task'&&Array.prototype.some.call(form.querySelectorAll('[data-subtask-title]'),function(input){return !input.value.trim();})){message('Bitte alle Teilaufgaben benennen oder leere Einträge entfernen.',true);return;}
    if(entry.kind==='task'&&Array.prototype.some.call(form.querySelectorAll('[data-note-text]'),function(input){return !input.value.trim();})){message('Bitte alle Notizen ausfüllen oder leere Einträge entfernen.',true);return;}
    try{
      var result=date&&date!==logic.date(entry)?logic.shift(draft,selected,date):{draft:clone(draft),affected:[],undated:[]};
      var target=find(selected,result.draft).item;
      target.title=title;target.description=String(data.get('description')||'').trim();target.planDependencyId=String(data.get('dependency')||'');
      if(entry.kind==='task'){
        target.chainWithPrevious=false;target.dependsOnPrevious=false;
        target.effortHours=Number(data.get('effort')||0);target.priority=String(data.get('priority')||'medium');target.urgency=String(data.get('urgency')||'normal');
        target.assigneeIds=data.getAll('assignees').map(String);target.assigneeId=target.assigneeIds[0]||'';target.labels=data.getAll('labels').map(String);
        target.subtasks=Array.prototype.map.call(form.querySelectorAll('[data-plan-subtask]'),function(row){
          var index=row.dataset.sourceIndex,source=index!==''&&Array.isArray(entry.item.subtasks)?entry.item.subtasks[Number(index)]:null;
          var subtask=source&&typeof source==='object'?clone(source):{};
          var completed=row.querySelector('[data-subtask-completed]').checked;
          subtask.id=row.dataset.subtaskId;subtask.title=row.querySelector('[data-subtask-title]').value.trim();
          subtask.assigneeId=row.querySelector('[data-subtask-assignee]').value;subtask.completed=completed;
          if(completed&&!subtask.completedAt)subtask.completedAt=new Date().toISOString();
          if(!completed)subtask.completedAt='';
          return subtask;
        });
        target.notes=Array.prototype.map.call(form.querySelectorAll('[data-plan-note]'),function(row){
          var index=row.dataset.sourceIndex,source=index!==''&&Array.isArray(entry.item.notes)?entry.item.notes[Number(index)]:null;
          var note=source&&typeof source==='object'?clone(source):{};
          note.id=row.dataset.noteId;note.text=row.querySelector('[data-note-text]').value.trim();note.createdAt=note.createdAt||new Date().toISOString();
          return note;
        });
        target.schedule=target.schedule||{};
        if(date!==logic.date(entry)||end!==String((entry.item.schedule||{}).rangeEnd||'')||scheduleMode!==String((entry.item.schedule||{}).mode||'none')){
          target.schedule={mode:scheduleMode,deadline:'',fixedAt:'',rangeStart:'',rangeEnd:''};
          if(scheduleMode==='deadline')target.schedule.deadline=date;
          else if(scheduleMode==='fixed')target.schedule.fixedAt=date;
          else if(scheduleMode==='range'){target.schedule.rangeStart=date;target.schedule.rangeEnd=end;}
        }
      }else{target.date=date;target.startTime=String(data.get('time')||'');target.endTime=String(data.get('endTime')||'');if(entry.kind==='event')target.type=String(data.get('type')||'meeting');if(target.startDate)target.startDate=date;}
      if(entry.kind==='milestone')result.draft.milestoneDraft.status='ready';
      logic.validate(result.draft);
      if(result.affected.length>1){showMovePreview(result);return;}
      persist(result.draft);render();message('Änderungen gespeichert.'+(result.undated.length?' '+result.undated.length+' abhängige Einträge bleiben ohne Datum.':''));
    }catch(error){message(error.message,true);}
  }
  function remove(){
    var entry=find(selected);if(!entry)return;
    var dependents=logic.items(draft).filter(function(item){return logic.predecessor(item)===selected;});
    if(dependents.length){message('Zuerst die Vorgängerverknüpfung der abhängigen Einträge entfernen.',true);return;}
    if(!window.confirm('„'+entry.item.title+'“ aus der Startvorlage löschen?'))return;
    var next=clone(draft),list=entry.kind==='task'?next.queuedTasks:entry.kind==='event'?next.queuedEvents:next.milestoneDraft.items;
    list.splice(entry.index,1);
    try{persist(next);selected='';render();message('Eintrag gelöscht.');}catch(error){message(error.message,true);}
  }
  function close(){if(busy){message('Bitte die KI-Anfrage zuerst abschließen.',true);return;}if(dirty&&!window.confirm('Ungespeicherte Änderungen verwerfen?'))return;if(calendar)calendar.destroy();if(externalDraggable)externalDraggable.destroy();dialog.close();dialog.remove();}
  dialog.addEventListener('cancel',function(event){event.preventDefault();close();});
  dialog.addEventListener('input',function(event){if(event.target.closest('.start-plan-form'))dirty=true;});
  dialog.addEventListener('change',function(event){
    var form=event.target.closest('.start-plan-form');if(!form)return;
    dirty=true;
    var mode=form.querySelector('[name="scheduleMode"]');if(!mode)return;
    var date=form.querySelector('[name="date"]'),end=form.querySelector('[name="end"]');
    if(event.target===mode){
      if(mode.value==='none'||mode.value==='asap'){date.value='';end.value='';}
      else if(mode.value!=='range')end.value='';
    }else if(event.target===date&&date.value&&(mode.value==='none'||mode.value==='asap'))mode.value='fixed';
    else if(event.target===end&&end.value)mode.value='range';
    form.querySelector('[data-date-label]').textContent=mode.value==='deadline'?'Frist':'Datum';
  });
  dialog.addEventListener('submit',function(event){if(event.target.matches('.start-plan-form')){event.preventDefault();saveForm(event.target);}});
  dialog.addEventListener('dragstart',function(event){var item=event.target.closest('[data-select][draggable]');if(item){event.dataTransfer.setData('text/plain',item.dataset.select);window.setTimeout(function(){item.classList.add('is-dragging');},0);}});
  dialog.addEventListener('dragend',function(event){var item=event.target.closest('[data-select][draggable]');if(item)item.classList.remove('is-dragging');});
  dialog.addEventListener('dragover',function(event){if(event.target.closest('[data-drop-date]'))event.preventDefault();});
  dialog.addEventListener('drop',function(event){var cell=event.target.closest('[data-drop-date]');if(cell){event.preventDefault();proposeMove(event.dataTransfer.getData('text/plain'),cell.dataset.dropDate);}});
  dialog.addEventListener('click',function(event){
    var button=event.target.closest('button');if(!button)return;
    if(button.dataset.select){select(button.dataset.select);return;}
    var action=button.dataset.action;
    if(action==='close')close();
    else if(action==='add-subtask'){
      var list=inspector.querySelector('.start-plan-subtask-list');
      var employees=window.DataLayer.getEmployees?window.DataLayer.getEmployees():[];
      list.insertAdjacentHTML('beforeend',subtaskRow({},'',employees));dirty=true;
      list.lastElementChild.querySelector('[data-subtask-title]').focus();
    }
    else if(action==='remove-subtask'){var row=button.closest('[data-plan-subtask]');if(row){row.remove();dirty=true;}}
    else if(action==='add-note'){
      var notes=inspector.querySelector('.start-plan-note-list');notes.insertAdjacentHTML('beforeend',noteRow({},''));dirty=true;
      notes.lastElementChild.querySelector('[data-note-text]').focus();
    }
    else if(action==='remove-note'){var note=button.closest('[data-plan-note]');if(note){note.remove();dirty=true;}}
    else if(action==='timeline'||action==='calendar'){view=action;render();}
    else if(action==='previous'||action==='next'||action==='today'){if(action==='today')month=today().slice(0,7)+'-01';else monthStep(action==='next'?1:-1);render();}
    else if(action==='new-task'||action==='new-event'||action==='new-milestone')add(action.slice(4));
    else if(action==='discard'){dirty=false;renderInspector();message('Änderungen verworfen.');}
    else if(action==='delete')remove();
    else if(action==='cancel-move'){pending=null;preview.hidden=true;}
    else if(action==='confirm-move'&&pending){try{persist(pending.draft);pending=null;preview.hidden=true;render();message('Verschiebung gespeichert.');}catch(error){message(error.message,true);preview.hidden=true;}}
    else if(action==='ai-schedule'&&options.generateSchedule){
      if(busy||dirty){message('Bitte zuerst die laufende Bearbeitung abschließen.',true);return;}
      if(!logic.items(draft).some(function(entry){return entry.kind==='task'&&!logic.date(entry);})){message('Es gibt keine unterminierten Aufgaben.',true);return;}
      var scheduleSnapshot=JSON.stringify(draft);
      busy=true;button.disabled=true;message('KI erstellt Terminvorschläge ...');
      Promise.resolve(options.generateSchedule(projectId,clone(draft))).then(function(suggestions){
        if(dirty||JSON.stringify(draft)!==scheduleSnapshot)throw new Error('Die Planung wurde während der Anfrage geändert. Bitte erneut versuchen.');
        var result=logic.scheduleSuggestions(draft,suggestions);
        if(!result.affected.length){message('Keine gültigen Terminvorschläge erhalten. Bestehende Daten und Vorgänger wurden berücksichtigt.',true);return;}
        showMovePreview(result,true);message('Terminvorschläge zur Prüfung bereit.');
      }).catch(function(error){message('KI-Terminierung fehlgeschlagen: '+error.message,true);}).finally(function(){busy=false;button.disabled=false;});
    }
    else if(action==='ai'&&options.generateMilestones){
      if(dirty){message('Bitte zuerst die Änderungen im Detailbereich speichern.',true);return;}
      if(busy)return;
      if(draft.milestoneDraft.items.length&&!window.confirm('Vorhandene Meilensteinentwürfe durch neue KI-Vorschläge ersetzen?'))return;
      var milestoneSnapshot=JSON.stringify(draft);
      busy=true;button.disabled=true;message('KI erstellt Meilensteinvorschläge ...');
      Promise.resolve(options.generateMilestones(projectId)).then(function(items){
        if(dirty||JSON.stringify(draft)!==milestoneSnapshot)throw new Error('Die Planung wurde während der Anfrage geändert. Bitte erneut versuchen.');
        if(!items.length){message('Die KI hat keine Meilensteine vorgeschlagen.',true);return;}
        var next=clone(draft);next.milestoneDraft.items=items;next.milestoneDraft.status='ready';next.milestoneDraft.generatedAt=new Date().toISOString();
        logic.validate(next);
        pending={draft:next};
        preview.innerHTML='<div class="start-plan-preview-box"><div class="start-plan-preview-head"><div><span class="start-plan-kicker">KI-VORSCHLAG</span><h3>Meilensteine prüfen</h3></div><button type="button" class="start-plan-icon" data-action="cancel-move" aria-label="Abbrechen"><span class="material-symbols-rounded">close</span></button></div><ul>'+items.map(function(item){return '<li><span>'+escapeHtml(item.title)+'</span><strong>'+escapeHtml(formatDate(item.date))+'</strong></li>';}).join('')+'</ul><div class="start-plan-preview-actions"><button type="button" class="btn btn-secondary" data-action="cancel-move">Abbrechen</button><button type="button" class="btn btn-primary" data-action="confirm-move">Vorschläge übernehmen</button></div></div>';
        preview.hidden=false;message('KI-Vorschläge zur Prüfung bereit.');
      }).catch(function(error){message('KI-Vorschlag fehlgeschlagen: '+error.message,true);}).finally(function(){busy=false;button.disabled=false;});
    }
  });
  render();
}

window.StartPlanUI={open:open};
})();