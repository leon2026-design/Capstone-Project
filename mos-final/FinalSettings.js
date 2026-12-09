const FINAL_ID = PropertiesService.getScriptProperties().getProperty('FINAL_SCRIPT_ID');
const FINAL_BINDINGS = {
  PARSER_INPUT_FOLDER:'',
  PARSER_OUTPUT_FOLDER:'',
  CONTACT_DATABASE_SPREADSHEET_ID:'',
  SPREADSHEET_DATA_EXTRACTION:''
};
const FINAL_DEFAULTS = {time:'16:00',zone:'America/New_York',first:'',last:'',writerIpi:'',publisher:'',publisherIpi:'',share:'100'};
function finalAdmin_() {
  const email = Session.getActiveUser().getEmail().toLowerCase();
  const props=PropertiesService.getScriptProperties();
  const admins=[props.getProperty('FINAL_ADMIN'),props.getProperty('FINAL_BRAD_EMAIL')].filter(Boolean).map(s=>s.trim().toLowerCase());
  if (ScriptApp.getScriptId() !== FINAL_ID || !email || !admins.includes(email)) throw Error('Sign in with the MOS administrator account. The deployment owner must initialize access in the script editor.');
  return email;
}
// Run from the editor as the deployment and trigger owner.
function initializeFinalOwner_() {
  const email = Session.getActiveUser().getEmail().toLowerCase();
  const file = DriveApp.getFileById(FINAL_ID);
  const store = PropertiesService.getScriptProperties();
  if (ScriptApp.getScriptId() !== FINAL_ID || !email || !['OWNER','EDIT','ORGANIZER','FILE_ORGANIZER'].includes(String(file.getAccess(email))) ||
      (store.getProperty('FINAL_ADMIN') && store.getProperty('FINAL_ADMIN') !== email)) throw Error('Initialize once as the intended deployment owner.');
  if (file.getName() !== 'MOS FINAL') file.setName('MOS FINAL');
  PropertiesService.getScriptProperties().setProperty('FINAL_ADMIN',email);
}
function finalSettings() {
  finalAdmin_();
  const p = PropertiesService.getScriptProperties().getProperties();
  const resources = {};
  for (const key of Object.keys(FINAL_BINDINGS)) resources[key] = p[key] || FINAL_BINDINGS[key];
  return {resources, ...FINAL_DEFAULTS,...JSON.parse(p.FINAL_SETTINGS || '{}'),ready:!!p.FINAL_SETTINGS,keySet:!!p.OPENAI_API_KEY,
    enabled:!!p.MOS_PICKUP_DAILY_CLOCK, released:p.FINAL_HANDOFF==='verified'};
}
function finalInspect(resources) {
  finalAdmin_();
  const ids = {}, names = {};
  for (const key of Object.keys(FINAL_BINDINGS)) {
    const raw = String(resources[key] || '').trim();
    const id = raw.match(/^(?:https:\/\/(?:drive|docs)\.google\.com\/[^?#]*?(?:folders\/|d\/))?([\w-]{10,})(?:[/?#].*)?$/)?.[1];
    if (!id) throw Error('Enter a Google URL or ID for '+key);
    try {
      const folder = key.endsWith('FOLDER');
      const file = folder ? DriveApp.getFolderById(id) : DriveApp.getFileById(id);
      if (file.isTrashed() || !['OWNER','EDIT','ORGANIZER','FILE_ORGANIZER'].includes(String(file.getAccess(Session.getActiveUser().getEmail())))) throw Error();
      if (!folder) {
        const book = SpreadsheetApp.openById(id);
        const tab = key === 'CONTACT_DATABASE_SPREADSHEET_ID' ? 'Master_Contacts' : 'MA_Section_Staging';
        if (!book.getSheetByName(tab)) throw Error('Missing tab '+tab);
      }
      names[key]=file.getName(); ids[key]=id;
    } catch(e) { throw Error(key+' requires editor access and the expected resource. '+(String(e.message).startsWith('Missing tab')?e.message:'')); }
  }
  if (new Set(Object.values(ids)).size !== 4) throw Error('Choose four distinct resources.');
  return {ids,names};
}
function finalTestConnection(key) {
  finalAdmin_();
  const secret = String(key || PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY') || '').trim();
  if (!secret) throw Error('Enter an OpenAI API key.');
  const res=UrlFetchApp.fetch('https://api.openai.com/v1/models',{headers:{Authorization:'Bearer '+secret},muteHttpExceptions:true,followRedirects:false});
  if (res.getResponseCode()!==200) throw Error('OpenAI connection failed (HTTP '+res.getResponseCode()+').');
  return 'Connected to OpenAI';
}
function finalSave(input) {
  finalAdmin_();
  const {ids}=finalInspect(input.resources);
  const settings={};
  for(const k of Object.keys(FINAL_DEFAULTS)) settings[k]=String(input[k]??'').trim().slice(0,250);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(settings.time)) throw Error('Choose a pickup time.');
  try {new Intl.DateTimeFormat('en',{timeZone:settings.zone}).format(new Date());} catch(_) {throw Error('Enter an IANA time zone, such as America/New_York.');}
  if (!settings.last || !settings.publisher || !/^\d{9,11}$/.test(settings.writerIpi) || settings.publisherIpi && !/^\d{9,11}$/.test(settings.publisherIpi) || !/^\d{1,3}(\.\d{1,2})?$/.test(settings.share) || +settings.share<=0 || +settings.share>100) throw Error('Check the writer, publisher, IPIs and collection share.');
  if (input.key) finalTestConnection(input.key);
  if (input.submitter) {
    settings.submitter={};
    for(const [key,max] of Object.entries({submitterName:120,email:254,company:120,phone:50,label:50,reviewerName:120})){
      const value=String(input.submitter[key]||'').trim();
      if(value.length>max) throw Error('Mediabase field too long: '+key);
      settings.submitter[key]=value;
    }
  }
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try {
    const p=PropertiesService.getScriptProperties(), old=finalSettings();
    if(old.enabled && (old.time!==settings.time || old.zone!==settings.zone)) throw Error('Turn pickup off before changing the schedule.');
    if (old.released && Object.keys(ids).some(k=>ids[k]!==old.resources[k])) throw Error('The active queue is bound to its existing resources.');
    const changes={...ids,FINAL_SETTINGS:JSON.stringify(settings),MARKETING_EXTRACTION_PROVIDER:'openai',OPENAI_EXTRACTION_MODEL:'gpt-6-luna',OPENAI_RESEARCH_MODEL:'gpt-6-luna',MA06_MAX_CONTACTS_PER_RUN:'5',MA06_TIME_BUDGET_SECONDS:'210',OPENAI_REASONING_EFFORT:'low',OPENAI_RESEARCH_REASONING_EFFORT:'medium',MA06_MAX_PAGE_FETCHES:'4',OPENAI_RESEARCH_TIMEOUT_SECONDS:'90'};
    if(input.key) changes.OPENAI_API_KEY=String(input.key).trim();
    p.setProperties(changes,false);
    return finalSettings();
  } finally {lock.releaseLock();}
}
function finalPolicy_() {
  const p=PropertiesService.getScriptProperties().getProperties();
  return {ok:ScriptApp.getScriptId()===FINAL_ID && !!p.FINAL_SETTINGS,properties:p};
}
function finalWrite_() {
  finalAdmin_();
  if (!finalSettings().released) throw Error('Pickup and report changes unlock after the verified DEV handoff.');
}
function mosView_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }
function doGet(e) {
  finalAdmin_();
  const page=HtmlService.createTemplateFromFile('Index');
  page.consoleUrl=ScriptApp.getService().getUrl() || '';
  const view=e?.parameter?.workflow;
  page.initialView=!finalSettings().ready?'settings':(['reports','mlc','settings'].includes(view)?view:'overview');
  return page.evaluate().setTitle('MOS FINAL · Music Operations Suite').addMetaTag('viewport','width=device-width, initial-scale=1');
}
