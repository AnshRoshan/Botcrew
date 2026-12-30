import assert from "node:assert/strict";

export async function assertWorkspaceHistoryDiscovery(page,url,board) {
  const id = "f6000000-0000-4000-8000-000000000001", subjectId = "f6000000-0000-4000-8000-000000000002";
  const cursor = "f6000000-0000-4000-8000-000000000003", reads = [], memoryReads = [], runReads = [];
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
      const info = { id, agentId:subjectId, title:"Stored run fixture", status:"QUEUED", startedAt:"2035-01-01T00:00:00Z", truncated:false };
      const base = { workspaceId:board.workspace.id, scope:"runs" };
      runReads.push(input);
      if (input.q === "stale") return route.fulfill({json:{...base,workspaceId:"wrong",matches:[{...info,title:"Never show this run"}],scanned:1,next:null}});
      if (input.recordId) {
        assert.deepEqual(input,{scope:"runs",agentId:subjectId,recordId:id});
        return route.fulfill({json:{...base,record:runReads.length===3
          ? {...info,title:"Fresh run title",status:"COMPLETED",summary:"Never show a run summary"} : null}});
      }
      assert.deepEqual(input,{scope:"runs",q:"run fixture",...(runReads.length===2?{beforeId:cursor}:{})});
      const hit = runReads.length!==1;
      return route.fulfill({json:{...base,matches:hit?[{...info,summary:"Never show a run summary"}]:[],scanned:hit?1:64,next:hit?null:cursor}});
    }
    reads.push(input);
    if (input.recordId) {
      assert.deepEqual(input,{kind:"team",subjectId,recordId:id,offset:"0"});
      return route.fulfill({json:{workspaceId:board.workspace.id,record:{id,text:"A team record outside the selected seat.",nextOffset:null}}});
    }
    if (input.q === "stale") return route.fulfill({json:{workspaceId:"wrong",scope:"workspace",
      matches:[{id,kind:"team",subjectId,subjectName:"Never show this team",role:"user",createdAt:"2035-01-01T00:00:00Z",snippet:"Foreign context"}],next:null,scanned:1}});
    assert.deepEqual(input, {scope:"workspace",q:"fixture",...(reads.length === 1 ? {} : {beforeId:cursor})});
    return route.fulfill({json:{workspaceId:board.workspace.id,scope:"workspace",matches:input.beforeId
      ? [{id,kind:"team",subjectId,subjectName:"Discovery team",role:"user",createdAt:"2035-01-01T00:00:00Z",snippet:"Search fixture found"}] : [],
      scanned:input.beforeId ? 1 : 64,next:input.beforeId ? null : cursor}});
  });
  await page.goto(url);
  await page.getByRole("navigation",{name:"Sections"}).getByRole("button",{name:"Agents",exact:true}).click();
  await page.locator("#section-panel").getByRole("button",{name:/Desk/}).first().click();
  await page.getByText("Search across conversations",{exact:true}).click();
  const field = page.getByRole("textbox",{name:"Search workspace messages"});
  await field.fill("fixture"); await field.press("Enter");
  await page.getByText("0 matches in 64 messages on this page.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Search older workspace messages"}).click();
  await page.getByRole("button",{name:/Team: Discovery team/}).click();
  await page.getByRole("region",{name:"Workspace search result"}).getByText("A team record outside the selected seat.",{exact:true}).waitFor();
  await field.fill("stale"); await field.press("Enter");
  await page.getByText("Workspace history could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await page.getByText("Foreign context").count(),0);
  assert.equal(await page.getByRole("region",{name:"Workspace search result"}).count(),0);
  assert.equal(reads.length,4);
  await page.getByText("Search saved team memories",{exact:true}).click();
  const memoryField = page.getByRole("textbox",{name:"Search team memories"});
  await memoryField.fill("memory"); await memoryField.press("Enter");
  await page.getByText("0 matches in 64 memories on this page.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Search older team memories"}).click();
  await page.getByRole("button",{name:/Discovery team · decision/}).click();
  const preview = page.getByRole("region",{name:"Saved team memory"});
  await preview.getByText("Fresh saved memory outside the selected seat.",{exact:true}).waitFor();
  await preview.getByText(/Superseded/).waitFor();
  await page.getByRole("button",{name:"Close memory"}).click();
  await page.getByRole("button",{name:/Discovery team · decision/}).click();
  await page.getByText("This saved memory is no longer available.",{exact:true}).waitFor();
  assert.equal(await preview.count(),0);
  await memoryField.fill("stale"); await memoryField.press("Enter");
  await page.getByText("Saved team memories could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await page.getByText("Never show this memory").count(),0);
  assert.equal(memoryReads.length,5);
  await page.getByText("Search saved runs",{exact:true}).click();
  const runField = page.getByRole("textbox",{name:"Search run titles or status"});
  await runField.fill("run fixture"); await runField.press("Enter");
  await page.getByText("0 matches in 64 runs on this page.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Search older runs"}).click();
  const runHit = page.getByRole("button",{name:/Stored run fixture/});
  await runHit.click();
  const runPreview = page.getByRole("region",{name:"Saved run metadata"});
  await runPreview.getByRole("heading",{name:"Fresh run title"}).waitFor();
  await runPreview.getByText(/Recorded status: COMPLETED/).waitFor();
  assert.equal(await page.getByText("Never show a run summary").count(),0);
  await page.getByRole("button",{name:"Close run"}).click();
  await runHit.click();
  await page.getByText("This saved run is no longer available.",{exact:true}).waitFor();
  assert.equal(await runPreview.count(),0);
  await runField.fill("stale"); await runField.press("Enter");
  await page.getByText("Saved runs could not be read. Refresh or try again.",{exact:true}).waitFor();
  assert.equal(await page.getByText("Never show this run").count(),0);
  assert.equal(runReads.length,5);
}
