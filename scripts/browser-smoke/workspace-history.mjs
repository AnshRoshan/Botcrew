import assert from "node:assert/strict";

export async function assertWorkspaceHistoryDiscovery(page,url,board) {
  const id = "f6000000-0000-4000-8000-000000000001", subjectId = "f6000000-0000-4000-8000-000000000002";
  const cursor = "f6000000-0000-4000-8000-000000000003", reads = [], memoryReads = [], runReads = [];
  const deskId = "f6000000-0000-4000-8000-000000000004", studioId = "f6000000-0000-4000-8000-000000000005";
  const runId = "f6000000-0000-4000-8000-000000000006", otherRunId = "f6000000-0000-4000-8000-000000000007";
  const missingSeatId = "f6000000-0000-4000-8000-000000000008", missingRunId = "f6000000-0000-4000-8000-000000000009";
  board.agents[0].id = deskId;
  board.agents.push({...board.agents[0], id:studioId, name:"Studio"});
  board.overview.activeAgents = board.agents.length;
  const stored = { title:"Stored run fixture", status:"QUEUED", startedAt:"2035-01-01T00:00:00Z", truncated:false };
  const runHits = [
    {...stored, id:runId, agentId:deskId},
    {...stored, id:otherRunId, agentId:studioId},
    {...stored, title:"Stored unavailable-seat run", id:missingRunId, agentId:missingSeatId},
  ];
  let runUnavailable = false;
  let onDelayed, releaseDelayed, onSettled;
  const delayed = new Promise(resolve => { onDelayed = resolve; });
  const release = new Promise(resolve => { releaseDelayed = resolve; });
  const settled = new Promise(resolve => { onSettled = resolve; });
  let previewMode = "normal", previewSeen, releasePreview;
  const previewPending = new Promise(resolve => { previewSeen = resolve; });
  const previewPause = new Promise(resolve => { releasePreview = resolve; });
  await page.route("**/api/history/search", async route => {
    const req = route.request(); assert.equal(req.method(),"POST");
    assert.equal(req.headers()["x-arova-workspace"],board.workspace.id);
    const input = Object.fromEntries(new URLSearchParams(req.postData()));
    if (input.scope === "team-memories") {
      assert.ok(!req.url().includes("?"));
      memoryReads.push(input);
      const info = { id, teamId:subjectId, teamName:"Discovery team", kind:"decision", state:"superseded", createdAt:"2035-01-01T00:00:00Z" };
      const base = { workspaceId:board.workspace.id,scope:"team-memories" };
      if (input.q === "stale") return route.fulfill({json:{...base,workspaceId:"wrong",matches:[{...info,snippet:"Never show this memory"}],scanned:1,next:null}});
      if (input.recordId) {
        assert.deepEqual(input,{scope:"team-memories",teamId:subjectId,recordId:id});
        return route.fulfill({json:{...base,record:memoryReads.length === 3
          ? {...info,text:"Fresh saved memory outside the selected seat.",truncated:false} : null}});
      }
      assert.deepEqual(input,{scope:"team-memories",q:"memory",...(memoryReads.length===2?{beforeId:cursor}:{})});
      const hit = memoryReads.length!==1;
      return route.fulfill({json:{...base,matches:hit?[{...info,snippet:"Saved memory fixture"}]:[],scanned:hit?1:64,next:hit?null:cursor}});
    }
    if (input.scope === "runs") {
      assert.ok(!req.url().includes("?"));
      const info = runHits[0];
      const base = { workspaceId:board.workspace.id, scope:"runs" };
      runReads.push(input);
      if (input.q === "late run") {
        onDelayed();
        await release;
        // A browser may already have cancelled this now-unmounted reader.
        try {
          await route.fulfill({json:{...base,matches:[{...info,title:"Late record from closed scope"}],scanned:1,next:null}});
        } catch (error) {
          if (!/aborted|cancel|invalid interception|no resource/i.test(String(error))) throw error;
        } finally { onSettled(); }
        return;
      }
      if (input.q === "stale") return route.fulfill({json:{...base,workspaceId:"wrong",matches:[{...info,title:"Never show this run"}],scanned:1,next:null}});
      if (input.recordId) {
        const row = runHits.find(row=>row.id===input.recordId);
        assert.ok(row);
        assert.deepEqual(input,{scope:"runs",agentId:row.agentId,recordId:row.id});
        return route.fulfill({json:{...base,record:runUnavailable
          ? null : {...row,title:"Fresh run title",status:"COMPLETED",summary:"Never show a run summary"}}});
      }
      assert.deepEqual(input,{scope:"runs",q:"run fixture",...(runReads.length===2?{beforeId:cursor}:{})});
      const hit = runReads.length!==1;
      return route.fulfill({json:{...base,matches:hit?runHits.map(row=>({...row,summary:"Never show a run summary"})):[],scanned:hit?runHits.length:64,next:hit?null:cursor}});
    }
    reads.push(input);
    if (input.recordId) {
      assert.ok(input.offset === "0" || input.offset === "8192");
      assert.deepEqual(input,{kind:"team",subjectId,recordId:id,offset:input.offset});
      if (previewMode === "delay") { previewSeen(); await previewPause; }
      if (previewMode === "missing") return route.fulfill({json:{workspaceId:board.workspace.id,record:null}});
      if (previewMode === "refuse") return route.fulfill({status:403,json:{error:"No longer available."}});
      return route.fulfill({json:{workspaceId:board.workspace.id,record:{id,
        text:input.offset === "0" ? "A team record outside the selected seat." : "The next saved message portion.",
        nextOffset:input.offset === "0" ? 8192 : null}}});
    }
    if (input.q === "stale") return route.fulfill({json:{workspaceId:"wrong",scope:"workspace",
      matches:[{id,kind:"team",subjectId,subjectName:"Never show this team",role:"user",createdAt:"2035-01-01T00:00:00Z",snippet:"Foreign context"}],next:null,scanned:1}});
    assert.deepEqual(input, {scope:"workspace",q:"fixture",...(input.beforeId ? {beforeId:cursor} : {})});
    return route.fulfill({json:{workspaceId:board.workspace.id,scope:"workspace",matches:input.beforeId
      ? [{id,kind:"team",subjectId,subjectName:"Discovery team",role:"user",createdAt:"2035-01-01T00:00:00Z",snippet:"Search fixture found"}] : [],
      scanned:input.beforeId ? 1 : 64,next:input.beforeId ? null : cursor}});
  });
  await page.goto(url);
  await page.getByRole("navigation",{name:"Sections"}).getByRole("button",{name:"Agents",exact:true}).click();
  await page.locator("#section-panel").getByRole("button",{name:/Desk/}).first().click();
  const history = page.getByText("Conversation history",{exact:true});
  await history.click();
  const source = page.getByRole("combobox",{name:"Search in",exact:true});
  assert.equal(await source.inputValue(),"current");
  await source.selectOption("workspace");
  const field = page.getByRole("textbox",{name:"Search workspace messages"});
  const hit = page.getByRole("button",{name:/Team: Discovery team/});
  const messagePreview = page.getByRole("region",{name:"Workspace search result"});
  async function findMessage() {
    await field.fill("fixture"); await field.press("Enter");
    await page.getByText("0 matches in 64 messages on this page.",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Search older workspace messages"}).click();
    await hit.waitFor();
  }
  await findMessage();
  await hit.focus(); await hit.press("Enter");
  await messagePreview.getByText("A team record outside the selected seat.",{exact:true}).waitFor();
  await messagePreview.locator("h3:focus").waitFor();
  const portion = messagePreview.getByRole("button",{name:"Read next portion"});
  await portion.focus(); await portion.press("Enter");
  await messagePreview.getByText("The next saved message portion.",{exact:true}).waitFor();
  const heading = messagePreview.locator("h3:focus");
  await heading.waitFor(); await heading.press("Escape");
  assert.equal(await messagePreview.count(),0);
  assert.ok(await hit.evaluate(el=>el===document.activeElement));

  previewMode = "delay";
  await hit.press("Enter"); await previewPending;
  assert.ok(await hit.evaluate(el=>el===document.activeElement));
  assert.equal(await hit.getAttribute("aria-disabled"),"true");
  await field.focus(); releasePreview();
  await messagePreview.getByText("A team record outside the selected seat.",{exact:true}).waitFor();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.ok(await field.evaluate(el=>el===document.activeElement));
  await messagePreview.getByRole("button",{name:"Close message"}).click();
  assert.ok(await hit.evaluate(el=>el===document.activeElement));

  previewMode = "missing";
  await hit.press("Enter");
  await page.getByText("The saved record is no longer available.",{exact:true}).waitFor();
  assert.equal(await messagePreview.count(),0);
  assert.equal(await hit.count(),0);
  assert.ok(await field.evaluate(el=>el===document.activeElement));

  // Even a previously observed hit needs its fresh read to be authorised.
  previewMode = "refuse";
  await findMessage();
  await hit.focus(); await hit.press("Enter");
  await page.getByText("Workspace history could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await messagePreview.count(),0);
  assert.equal(await hit.count(),0);
  assert.ok(await field.evaluate(el=>el===document.activeElement));

  await field.fill("stale"); await field.press("Enter");
  await page.getByText("Workspace history could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await page.getByText("Foreign context").count(),0);
  assert.equal(await page.getByRole("region",{name:"Workspace search result"}).count(),0);
  assert.equal(reads.length,10);
  await source.selectOption("memories");
  assert.equal(await field.count(),0);
  assert.equal(memoryReads.length,0);
  const memoryField = page.getByRole("textbox",{name:"Search team memories"});
  await memoryField.fill("memory"); await memoryField.press("Enter");
  await page.getByText("0 matches in 64 memories on this page.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Search older team memories"}).click();
  const memoryHit = page.getByRole("button",{name:/Discovery team · decision/});
  await memoryHit.focus(); await memoryHit.press("Enter");
  const preview = page.getByRole("region",{name:"Saved team memory"});
  await preview.getByText("Fresh saved memory outside the selected seat.",{exact:true}).waitFor();
  await preview.getByText(/Superseded/).waitFor();
  await preview.locator("h3:focus").waitFor();
  await page.getByRole("button",{name:"Close memory"}).click();
  assert.ok(await memoryHit.evaluate(el=>el===document.activeElement));
  await page.getByRole("button",{name:/Discovery team · decision/}).click();
  await page.getByText("This saved memory is no longer available.",{exact:true}).waitFor();
  assert.equal(await preview.count(),0);
  assert.ok(await memoryField.evaluate(el=>el===document.activeElement));
  await memoryField.fill("stale"); await memoryField.press("Enter");
  await page.getByText("Saved team memories could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await page.getByText("Never show this memory").count(),0);
  assert.equal(memoryReads.length,5);
  await source.selectOption("runs");
  assert.equal(await memoryField.count(),0);
  assert.equal(runReads.length,0);
  const runField = page.getByRole("textbox",{name:"Search run titles or status"});
  await runField.fill("run fixture"); await runField.press("Enter");
  await page.getByText("0 matches in 64 runs on this page.",{exact:true}).waitFor();
  await page.getByText("No matches on this page. Search older runs to continue.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Search older runs"}).click();
  const runPanel = page.getByRole("region",{name:"Saved runs search"});
  const deskHit = runPanel.getByRole("button",{name:/Stored run fixture.*Current seat: Desk/});
  const studioHit = runPanel.getByRole("button",{name:/Stored run fixture.*Current seat: Studio/});
  const missingHit = runPanel.getByRole("button",{name:/Stored unavailable-seat run.*Current seat name unavailable/});
  await deskHit.waitFor(); await studioHit.waitFor(); await missingHit.waitFor();
  await studioHit.focus(); await studioHit.press("Enter");
  const runPreview = page.getByRole("region",{name:"Saved run metadata"});
  await runPreview.getByRole("heading",{name:"Fresh run title"}).waitFor();
  await runPreview.getByText("Current seat: Studio",{exact:true}).waitFor();
  await runPreview.getByText(/Recorded status: COMPLETED/).waitFor();
  assert.equal(await page.getByText("Never show a run summary").count(),0);
  await runPreview.locator("h3:focus").waitFor();

  // The existing manual board read updates visible names in both hits and the
  // already-open exact preview, without replaying the historical request.
  const activity = page.getByRole("button",{name:"Activity record",exact:true});
  await activity.click();
  board.agents[1] = {...board.agents[1],name:"Renamed studio"};
  await page.getByRole("button",{name:"Refresh activity",exact:true}).click();
  await runPreview.getByText("Current seat: Renamed studio",{exact:true}).waitFor();
  const renamedHit = runPanel.getByRole("button",{name:/Stored run fixture.*Current seat: Renamed studio/});
  await renamedHit.waitFor();
  assert.equal(await studioHit.count(),0);
  assert.equal(runReads.length,3);
  await activity.click();

  await runPreview.getByRole("heading",{name:"Fresh run title"}).focus();
  await runPreview.locator("h3:focus").press("Escape");
  assert.equal(await runPreview.count(),0);
  assert.ok(await renamedHit.evaluate(el=>el===document.activeElement));

  await deskHit.click();
  await runPreview.getByText("Current seat: Desk",{exact:true}).waitFor();
  await runPreview.getByRole("button",{name:"Close run"}).click();
  await missingHit.click();
  await runPreview.getByText("Current seat name unavailable in the loaded workspace",{exact:true}).waitFor();
  const visibleRuns = await runPanel.innerText();
  for (const value of [deskId,studioId,missingSeatId,runId,otherRunId,missingRunId]) assert.ok(!visibleRuns.includes(value));
  await runPreview.getByRole("button",{name:"Close run"}).click();

  runUnavailable = true;
  await renamedHit.click();
  await page.getByText("This saved run is no longer available.",{exact:true}).waitFor();
  assert.equal(await runPreview.count(),0);
  await runField.fill("stale"); await runField.press("Enter");
  await page.getByText("Saved runs could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await page.getByText("Never show this run").count(),0);
  assert.equal(runReads.length,7);

  // Switching and reopening is local UI state. Never replay a private query in
  // a new scope or leave a prior preview or search result mounted.
  await runField.fill("late run"); await runField.press("Enter"); await delayed;
  await source.selectOption("memories");
  await memoryField.waitFor();
  releaseDelayed(); await settled;
  assert.equal(await page.getByText("Late record from closed scope").count(),0);
  assert.equal(await memoryField.inputValue(),"");
  assert.equal(await runField.count(),0);
  await history.click();
  await source.waitFor({state:"detached"});
  await history.click();
  assert.equal(await source.inputValue(),"current");
  assert.equal(await memoryField.count(),0);
  assert.equal(reads.length,10);
  assert.equal(memoryReads.length,5);
  assert.equal(runReads.length,8);

  const latest = {scope:"workspace",q:"fixture"};
  const older = {...latest,beforeId:cursor};
  const record = {kind:"team",subjectId,recordId:id,offset:"0"};
  assert.deepEqual(reads,[latest,older,record,{...record,offset:"8192"},record,record,latest,older,record,{scope:"workspace",q:"stale"}]);

  assert.deepEqual(runReads,[
    {scope:"runs",q:"run fixture"},{scope:"runs",q:"run fixture",beforeId:cursor},
    {scope:"runs",agentId:studioId,recordId:otherRunId},
    {scope:"runs",agentId:deskId,recordId:runId},
    {scope:"runs",agentId:missingSeatId,recordId:missingRunId},
    {scope:"runs",agentId:studioId,recordId:otherRunId},
    {scope:"runs",q:"stale"},{scope:"runs",q:"late run"},
  ]);

  // The search module itself fits a narrow viewport with a native selector.
  await page.setViewportSize({width:320,height:740});
  const bounds = await source.evaluate(el => {
    const reader = el.closest("details"), r = reader.getBoundingClientRect(), c = el.getBoundingClientRect();
    return { width:r.width, available:document.documentElement.clientWidth, start:c.left-r.left, end:r.right-c.right };
  });
  assert.ok(bounds.width>0 && bounds.width<=bounds.available+1 && bounds.start>=-1 && bounds.end>=-1);
}
