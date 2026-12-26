import assert from "node:assert/strict";

export async function assertWorkspaceHistoryDiscovery(page,url,board) {
  const id = "f6000000-0000-4000-8000-000000000001", subjectId = "f6000000-0000-4000-8000-000000000002";
  const cursor = "f6000000-0000-4000-8000-000000000003", reads = [];
  await page.route("**/api/history/search", async route => {
    const req = route.request(); assert.equal(req.method(),"POST");
    assert.equal(req.headers()["x-arova-workspace"],board.workspace.id);
    const input = Object.fromEntries(new URLSearchParams(req.postData())); reads.push(input);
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
}
