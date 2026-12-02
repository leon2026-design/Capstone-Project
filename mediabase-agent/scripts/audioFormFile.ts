import { promises as fs } from "node:fs";
import { prepareAudioFormPreview } from "../src/audio/audioFormPreparation";

fs.readFile(process.argv[3], "utf8")
  .then(text => prepareAudioFormPreview(process.argv[2], process.argv[4], JSON.parse(text)))
  .then(result => console.log(JSON.stringify(result)))
  .catch(error => {
    const message = String(error.message);
    const safe = /^[A-Z_]+(?::[a-zA-Z]+)?$/.test(message)
      ? message : "REVIEW_VALIDATION_FAILED";
    console.log(JSON.stringify({ status: "BLOCKED", reason: safe }));
    process.exitCode = 1;
  });
