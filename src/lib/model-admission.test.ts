import { test } from "node:test";
import assert from "node:assert/strict";
import { requestCompletion, ModelAdmissionError, type ProviderProfile } from "./model-gateway.ts";

test("every completion attempt needs a new reservation; a denial is not transport or usage", async () => {
  const profile: ProviderProfile = { name:"admission_fixture", label:"fixture", configured:true, modelPinned:true,
    base:"https://fixture.invalid/v1", model:"fixture", vision:false, maxContextTokens:8000, builtIn:false };
  const prev=process.env.ADMISSION_FIXTURE_API_KEY;
  process.env.ADMISSION_FIXTURE_API_KEY="synthetic-test-only";
  try {
    for (const mode of ["denied","unknown","retry","cancel","ownership"] as const) {
      const log:string[]=[]; const controller=new AbortController();
      let sent=0;
      const request=requestCompletion({ profile, messages:[], stream:mode==="retry", signal:controller.signal,
        admitAttempt:async provider=>{
          assert.equal(provider,profile.name);
          log.push("budget");
          if(mode==="unknown") throw new Error("PRIVATE_DATABASE_DETAIL");
          if(mode==="cancel")controller.abort();
          return mode!=="denied" && sent===0;
        },
        admitTransport:async()=>{ log.push("owner"); return mode!=="ownership"; },
        fetchImpl:async(_url, init)=>{
          assert.equal(init?.method,"POST");log.push("post");sent++;
          return new Response("",{status:422}); // negotiated retry without stream_options
        }
      });
      await assert.rejects(request,err=>{
        if(mode==="cancel") return err instanceof DOMException && err.name==="AbortError";
        if(mode==="ownership") return err instanceof Error && /no longer owns/.test(err.message);
        return err instanceof ModelAdmissionError && err.exhausted===(mode!=="unknown") &&
          err.earlierAttempts===(mode==="retry"?1:0) && !err.message.includes("PRIVATE");
      });
      assert.deepEqual(log,mode==="retry"?["budget","owner","post","budget"]:mode==="ownership"?["budget","owner"]:["budget"]);
    }
  } finally {
    if(prev===undefined)delete process.env.ADMISSION_FIXTURE_API_KEY; else process.env.ADMISSION_FIXTURE_API_KEY=prev;
  }
});
