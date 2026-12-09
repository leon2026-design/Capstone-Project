function mosGetDocumentStatus(...args) {
  finalAdmin_();
  return finalRuntime_().mosGetDocumentStatus(...args);
}
function mosGetPickupStatus(...args) {
  finalAdmin_();
  return finalRuntime_().mosGetPickupStatus(...args);
}
function mosGetContactReviewQueue(...args) {
  finalAdmin_();
  return finalRuntime_().mosGetContactReviewQueue(...args);
}
function mosMlcDownloadRegistration(...args) {
  finalAdmin_();
  return finalRuntime_().mosMlcDownloadRegistration(...args);
}
function mosMlcInspectImport(...args) {
  finalAdmin_();
  return finalRuntime_().mosMlcInspectImport(...args);
}
function mosMlcDownloadImport(...args) {
  finalAdmin_();
  return finalRuntime_().mosMlcDownloadImport(...args);
}
function mosStartDocumentTest(...args) {
  finalWrite_();
  return finalRuntime_().mosStartDocumentTest(...args);
}
function mosAdvanceDocumentTest(...args) {
  finalWrite_();
  return finalRuntime_().mosAdvanceDocumentTest(...args);
}
function mosControlDocumentTest(...args) {
  finalTriggerOwner_();
  finalWrite_();
  return finalRuntime_().mosControlDocumentTest(...args);
}
function finalTriggerOwner_() {
  if(finalAdmin_()!==PropertiesService.getScriptProperties().getProperty("FINAL_ADMIN")) throw Error("Only the designated trigger owner can change pickup.");
}
function mosSetDailyPickup(...args) {
  finalTriggerOwner_();
  finalWrite_();
  return finalRuntime_().mosSetDailyPickup(...args);
}
function mosUploadPickupReport(...args) {
  finalWrite_();
  return finalRuntime_().mosUploadPickupReport(...args);
}
function mosRetryPickupReport(...args) {
  finalTriggerOwner_();
  finalWrite_();
  return finalRuntime_().mosRetryPickupReport(...args);
}
function mosReviewContactCandidate(...args) {
  finalWrite_();
  return finalRuntime_().mosReviewContactCandidate(...args);
}
function mosDailyPickup_(event) {
  if (PropertiesService.getScriptProperties().getProperty('FINAL_HANDOFF') !== 'verified') return;
  return finalRuntime_().mosDailyPickup_(event);
}
function mosPickupBatch_(event) {
  if (PropertiesService.getScriptProperties().getProperty('FINAL_HANDOFF') !== 'verified') return;
  return finalRuntime_().mosPickupBatch_(event);
}
function mosScanPickup_(event) {
  if (PropertiesService.getScriptProperties().getProperty('FINAL_HANDOFF') !== 'verified') return;
  return finalRuntime_().mosScanPickup_(event);
}
