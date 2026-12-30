// Exercise the staged web build as a page host. Only the editor canvas is in the pictures.
import { inspectFiles, walkActions, pressBar, reopenJapaneseDocuments } from "./panel-files.mjs";
import { once } from "node:events";
import { writeFileSync, createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { strict as assert } from "node:assert";

const id = process.env.EDITOR_ID;
const out = join(process.env.RUNNER_TEMP, "pictures");
const dist = join(process.env.RUNNER_TEMP, "out", `craft-${id}-web`);
const { chromium } = createRequire(join(out, "package.json"))("playwright");
const files = JSON.parse(readFileSync(join(dist, "moss-editor.json"), "utf8"));
const html = readFileSync(join(dist,"index.html"),"utf8");
const canvasId = html.match(/<canvas\b[^>]*\bid=["']([\w-]+)["']/i)?.[1] ?? id+"_canvas";
console.log(id,"host canvas",canvasId);
const width = 1100;
const height = 698;
// Serve the large wasm files as streams, outside the browser automation channel.
const server = createServer((request, response) => {
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
  const route = new URL(request.url, "http://127.0.0.1").pathname;
  if (route === "/") {
    response.writeHead(200, { ...headers, "Content-Type": "text/html" });
    return response.end(`<!doctype html><style>body{margin:0}canvas{display:block;width:100vw;height:100vh;outline:none}</style>
      <canvas id="${canvasId}" data-command-key="Ctrl" data-control="true" data-host="page" data-chrome="none" data-author="Reader" tabindex="0"></canvas>`);
  }
  const path = resolve(dist, route.slice(1));
  const stat = path.startsWith(dist + sep) && statSync(path, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return response.writeHead(404, headers).end();
  const mime = { ".wasm": "application/wasm", ".js": "text/javascript", ".json": "application/json", ".ttf": "font/ttf" };
  response.writeHead(200, { ...headers, "Content-Type": mime[extname(path)] ?? "application/octet-stream", "Content-Length": stat.size });
  createReadStream(path).on("error", () => response.destroy()).pipe(response);
});
const records = [];
let browser;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  const cases = [["en-US", "light"], ["ja-JP", "dark"], ["ja-JP", "light"], ["en-US", "dark"]];
  const textOnly = process.argv.includes("--japanese-text");
  for (const [locale, appearance] of textOnly ? cases.filter(([lang]) => lang === "ja-JP") : cases) {
    // The host language should win when the browser is set to something else.
    const hostOverride = locale === "ja-JP" && (textOnly || appearance === "light") && ["filmcraft", "deckcraft", "lightcraft", "wordcraft"].includes(id);
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: appearance, locale: hostOverride ? "en-US" : locale });
    const theme = readFileSync(new URL("./fixtures/moss-theme-" + appearance + ".json", import.meta.url), "utf8");
    const row = { id, locale, appearance, errors: [], actions: [], states: {} };
    records.push(row);
    page.on("filechooser",chooser=>void chooser.setFiles([]));
    page.on("dialog",dialog=>void dialog.dismiss());
    page.on("pageerror", e => row.errors.push(e.message.slice(0, 180)));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin+"/?webgl&control");
    const paint = () => page.evaluate(async () => {
      for (let i=0;i<8;i++) await new Promise(requestAnimationFrame);
    });
    const shot = async name => {
      await paint();
      row.states[name] = await page.locator("canvas").first().getAttribute("data-quiet");
      await page.screenshot({path:join(out,[id,locale,appearance,name].join("-")+".png")});
    };
    const ask = async detail => {
      await page.evaluate(({id,detail}) => document.querySelector("canvas").dispatchEvent(new CustomEvent(id+":quiet",{detail})), {id,detail});
      row.actions.push(detail);
      await paint();
    };
    const key = async k => {
      await page.keyboard.press(k);
      row.actions.push(k);
      await paint();
    };
    try {
      console.log(id,locale,appearance,"starting");
      row.boot = await page.evaluate(async ({ id, files, locale }) => {
        const c = document.querySelector("canvas");
        c.lang = locale;
        c.addEventListener(id+":ready",()=>c.dataset.ready="yes");
        const mod = await import("/"+files.glue);
        await mod.default({module_or_path:new URL(files.wasm,location.href).href});
        if (["filmcraft","effectcraft"].includes(id)) await mod.start(c.id);
        if (id==="lightcraft") {
          const font=await fetch("/lightcraft_zh_hans.otf");
          await mod.start(new Uint8Array(await font.arrayBuffer()));
          const command=async(name,args)=>{
            let timer;
            try {
              return await Promise.race([mod.command(name,args),new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(new Error("No response to "+name)),12000);
              })]);
            } finally { clearTimeout(timer); }
          };
          window.lightcraft={command,commands:()=>command("engine.commands","{}")};
        }
        if (id==="effectcraft" && !window[id]) {
          const request=(method,params)=>mod.request(method,params);
          window[id]={request,commands:()=>request("engine.commands",{}),execute:(command,params)=>request("engine.execute",{command,params})};
        }
        return Object.keys(mod).filter(k=>!k.startsWith("_")).slice(0,30);
      },{id,files,locale});
      await page.waitForFunction(()=>document.querySelector("canvas[data-quiet],canvas[data-ready]"),undefined,{timeout:30000});
      await page.evaluate(({id,theme,appearance})=>document.querySelector("canvas").dispatchEvent(new CustomEvent(id+":theme",{detail:{theme,appearance}})),{id,theme,appearance});
      await shot("start");
      console.log(id,locale,appearance,"ready");
      writeFileSync(join(out,id+"-walk.json"),JSON.stringify(records,null,2));
      if (row.states.start===null) console.log(id,"no panel state",await page.evaluate(()=>[document.querySelector("canvas").id, Object.keys(window).filter(k=>k.toLowerCase().includes("craft"))]));
      const command = async (name,params={}) => {
        console.log(id, locale, appearance, name);
        const result = await page.evaluate(async ({name,params,id})=>{
          const a=window[id];
          if (!a?.execute && !a?.command) return "no command API";
          try {
            const raw=await (a.execute?a.execute(name,params):a.command(name,JSON.stringify(params)));
            const answer=typeof raw==="string"?JSON.parse(raw):raw;
            return answer?.ok===false ? "refused" : "returned";
          } catch {return "refused"}
        },{name,params,id});
        row.actions.push([name,result]);
        await paint();
      };
      if(locale==="en-US"&&appearance==="light"){
        await pressBar(page,id,row,paint,"initialBar");
        await walkActions(page,id,row,paint,"initialActions");
        writeFileSync(join(out,id+"-walk.json"),JSON.stringify(records,null,2));
        await page.keyboard.press("Escape");
      }
      if (id==="filmcraft") await command("file.openDemoProject");
      else if (id==="effectcraft") await command("comp.new", {name:"Opening", width:960, height:540, duration:4});
      else if (id!=="lightcraft") await command("file.new",id==="photocraft"?{width:640,height:360,background:"white"}:{});
      if (id==="figcraft") await command("node.create",{type:"rectangle",x:0,y:0,width:80,height:60});
      if (id==="gridcraft") await command("range.setValues",{range:"A1",values:[["春の予定",3],["Notes 🌸",4]]});
      if (id==="wordcraft") await command("document.setText",{text:"春の予定 🌸   Notes"});
      if (id==="deckcraft" && locale==="ja-JP") await shot("prompts");
      if (id==="deckcraft") {
        await command("insert.textBox",{text:"春の予定🌸",rect:[120,160,300,60]});
        if(locale==="ja-JP"){
          assert.equal(row.actions.at(-1)[1],"returned");
          await shot("emoji");
        }
      }
      if (id==="pdfcraft" || id==="lightcraft") {
        await page.evaluate(id=>{
          const open=(name,bytes)=>document.querySelector("canvas").dispatchEvent(new CustomEvent(id+":open",{detail:{name,bytes:bytes.buffer}}));
          if(id==="lightcraft"){
            const c=document.createElement("canvas");
            c.width=96;c.height=64;
            const ctx=c.getContext("2d");ctx.fillStyle="#567768";ctx.fillRect(0,0,96,64);
            ctx.fillStyle="#f1c57b";ctx.fillRect(15,18,30,30);
            open("写真🌸.png",Uint8Array.from(atob(c.toDataURL().split(",")[1]),x=>x.charCodeAt(0)));
          }else{
            let s="%PDF-1.4\n";
            const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Count 1 /Kids [3 0 R] >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 380] /Resources << >> >>"];
            const x=["0000000000 65535 f "];
            for(const [i,o] of objects.entries()){x.push(String(s.length).padStart(10,"0")+" 00000 n ");s+=(i+1)+" 0 obj\n"+o+"\nendobj\n"}
            const offset=s.length;
            s+="xref\n0 4\n"+x.join("\n")+"\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n"+offset+"\n%%EOF\n";
            open("書類🌸.pdf",new TextEncoder().encode(s));
          }
        },id);
        await paint();
      }
      if(locale==="ja-JP"&&id==="gridcraft")await command("app.language.japanese");
      if (locale === "ja-JP") {
        if (id === "wordcraft") {
          await command("document.setText", {text:"春の予定　東京の森と山　あいうえお　カタカナ"});
          assert.equal(row.actions.at(-1)[1], "returned");
        }
        if (id === "figcraft") {
          await command("tool.text");
          await page.mouse.click(460,310);
          await command("text.edit.insert", {text:"春の予定　東京の森"});
          await command("text.edit.end");
        }
        if (id === "effectcraft") await command("layer.newText", {text:"春の予定"});
        if (id === "photocraft") await command("type.create", {text:"春の予定　東京の森", x:60, y:120, size:32});
        if (id === "vectorcraft") await command("text.create", {text:"春の予定　東京の森", x:80, y:100, size:32});
        await shot("japanese");
        if (id === "wordcraft") {
          await page.screenshot({path:join(out, [id,locale,appearance,"page-count"].join("-")+".png"), clip:{x:0, y:height-66, width:320, height:66}});
          await reopenJapaneseDocuments(page, row, shot);
        }
      }
      if(locale==="en-US"&&appearance==="light"){
        await inspectFiles(page,id,row,paint);
        await pressBar(page,id,row,paint,"editedBar");
        await walkActions(page,id,row,paint,"editedActions");
        writeFileSync(join(out,id+"-walk.json"),JSON.stringify(records,null,2));
      }
      await page.locator("canvas").first().focus();
      for (const k of ["Control+z","Control+Shift+z","Escape"]) await key(k);
      if (locale==="en-US" && appearance==="light") {
        row.api=await page.evaluate(async id=>{
          const a=window[id];
          const summary={names:Object.keys(a??{}),keys:[],sample:[]};
          if(!a)return summary;
          const json=r=>typeof r==="string"?JSON.parse(r):r;
          try {
            const raw=json(await (a.uiInspect?a.uiInspect():a.request?.("ui.inspect",{})));
            const data=raw?.result??raw;
            summary.keys=Object.keys(data??{});
            summary.ui=Object.keys(data?.ui??{}).slice(0,30);
            const controls=data?.elements??data?.ui?.elements??data?.ui?.controls??data?.ui;
            const sample=Object.values(controls??{}).slice(0,2);
            summary.controlShape=JSON.stringify(sample).slice(0,500);
            for(const [k,v] of Object.entries(data??{}))if(Array.isArray(v)&&v.length)summary.sample.push([k,v.length,Object.keys(v[0]??{}).slice(0,20)]);
            const cmd=json(await a.commands?.());
            const list=cmd?.result??cmd;
            const items=Array.isArray(list)?list:list?.commands;
            summary.catalog=items?.map(x=>typeof x==="string"?x:x.id??x.name).filter(Boolean);
            summary.commands=Object.keys(list??{}).slice(0,10);
            summary.textCommands=items?.filter(x=>["type.create","text.create","layer.newText","text.insert","graphics.newText"].includes(x.id??x.name)).map(x=>[x.id??x.name,x.params]);
            summary.fileCommands=items?.filter(x=>/^(file|document|export|import)\./.test(x.id??x.name)&&/import|export|openBytes|saveBytes|language/.test(x.id??x.name)).map(x=>[x.id??x.name,String(JSON.stringify(x.params)).slice(0,210)]);
            summary.first=items?.length?Object.keys(items[0]??{}).slice(0,24):[];
          } catch {summary.error="inspect unavailable"}
          return summary;
        },id);
      }
      if(locale==="en-US" && appearance==="light"){
        row.controls=[];
        for (const phase of ["document","left","right"]) {
          if(phase!=="document")await ask(phase);
          const controls=await page.evaluate(async id=>{
            const a=window[id];
            if(!a?.uiInspect&&!a?.request)return [];
            let resp;
            try{resp=await(a.uiInspect?a.uiInspect():a.request("ui.inspect",{}));}catch{return []}
            if(typeof resp==="string")resp=JSON.parse(resp);
            const items=[];
            function visit(node,path,depth){
              if(depth>6||!node||typeof node!=="object")return;
              const r=node.rect;
              const name=node.id??node.command??path;
              if(Array.isArray(r)&&r.length===4&&typeof name==="string"&&node.enabled!==false)items.push({name,r,role:node.role??node.kind});
              else for(const [key,value] of Object.entries(node))visit(value,key,depth+1);
            }
            visit(resp?.result??resp,"",0);
            return items;
          },id);
          row.controls.push({phase,controls});
          if(phase!=="document")await ask(phase);
        }
        row.pressed=[];
        for (const {name,r} of row.controls[0].controls) {
          const [x,y,w,h]=r;
          if(!/^(quiet\.|bar\.|tool\.|menu\.|home\.|view\.|insert\.|format\.|edit\.(undo|redo)$)/.test(name)||!/^[a-zA-Z0-9._-]+$/.test(name))continue;
          if(![x,y,w,h].every(Number.isFinite)||w<4||h<4||w>180||h>65||x<0||y<0||x+w>width||y+h>height)continue;
          if(/online|account|quit|publish|send|close|delete|exit|share|external|url|print/i.test(name))continue;
          await page.mouse.click(x+w/2,y+h/2);
          row.pressed.push(name);
          await key("Escape");
        }
        await page.locator("canvas").first().focus();
        for(const k of ["Control+a","Escape","Control+z","Control+y","Control+s","Control+Shift+s","Escape"])await key(k);
        const exportsById={gridcraft:["file.saveBytes","file.exportPdf","file.exportCsv","file.exportHtml"],wordcraft:["file.exportPdf","file.exportPng"],deckcraft:["file.saveBytes","file.export"],vectorcraft:["file.export.svg","file.export.png","file.export.pdf"],filmcraft:["file.exportEdl","file.exportOtio","file.exportFcp7Xml","file.exportFcpxml"]};
        row.exports=[];
        for (const name of exportsById[id]??[]) {
          const proof=await page.evaluate(async ({name,id})=>{
            try{
              const api=window[id];
              let reply=await api.execute(name,{});
              if(typeof reply==="string") reply=JSON.parse(reply);
              const o=reply?.result??reply;
              const s=o?.base64??o?.data??o?.bytes;
              const meta={name,ok:reply?.ok!==false,keys:Object.keys(o??{}).slice(0,15)};
              if(typeof s==="string" && s.length>8){
                const bytes=atob(s);
                meta.size=bytes.length;
                meta.prefix=Array.from(bytes.slice(0,8),c=>c.charCodeAt(0));
                if(bytes.startsWith("PK"))meta.central=bytes.includes("PK\x05\x06");
                if(bytes.startsWith("%PDF"))meta.trailer=bytes.endsWith("%%EOF")||bytes.trimEnd().endsWith("%%EOF");
                if(bytes.slice(1,4)==="PNG")meta.trailer=bytes.includes("IEND");
              }
              return meta;
            }catch(e){return {name,ok:false,error:String(e).slice(0,140)}}
          },{name,id});
          row.exports.push(proof);
          await key("Escape");
        }
      }
      await ask("left");
      await shot("left");
      await ask("left");
      await page.setViewportSize({width:380,height:620});
      await ask("right");
      await shot("narrow");
      await ask("right");
      await key("Escape");
      await key("Control+s");
      await key("Escape");
    } catch (e) {
      row.errors.push(String(e).slice(0,240));
      await page.screenshot({path:join(out,id+"-problem.png")}).catch(()=>{});
    } finally {
      console.log(id,locale,appearance,row.errors,row.actions.length);
      await page.close();
      writeFileSync(join(out,id+"-walk.json"),JSON.stringify(records,null,2));
    }
  }
  assert.equal(records.filter(r=>r.errors.length).length,0,"panel error during walk");
} finally {
  server.close();
  await browser?.close();
}
