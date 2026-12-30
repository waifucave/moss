// Input and output recorded from a disposable hosted page. Never retain model data or exports.
import { readFileSync, readdirSync } from "node:fs";
import { strict as assert } from "node:assert";
import { inflateSync } from "node:zlib";

function references(id) {
  const dir = "vendor/craft/" + id + "/patches";
  const values = new Set();
  for (const f of readdirSync(dir).filter(f => f.includes("quiet"))) {
    for (const line of readFileSync(dir+"/"+f,"utf8").split("\n")) {
      if (!line.startsWith("+")) continue;
      for(const match of line.matchAll(/"([a-z][a-zA-Z]+\.[a-z][A-Za-z0-9.]+)"/g))values.add(match[1]);
    }
  }
  return [...values].sort();
}

function check(bytes) {
  if (!bytes?.length) return "no bytes";
  const tag=bytes.subarray(0,12).toString("latin1");
  const end=bytes.subarray(-1024).toString("latin1");
  if (tag.startsWith("PK\x03\x04")) {
    const pos=bytes.lastIndexOf(Buffer.from("PK\x05\x06","latin1"));
    if(pos<0||pos+22>bytes.length)return "incomplete ZIP";
    const dir=bytes.readUInt32LE(pos+16);
    if(bytes.readUInt32LE(dir)!==0x02014b50)return "bad ZIP directory";
    for (const [member,kind] of [["xl/workbook.xml","XLSX"],["ppt/presentation.xml","PPTX"],["word/document.xml","DOCX"]])
      if(bytes.includes(member)&&bytes.includes("[Content_Types].xml"))return kind;
    return "ZIP";
  }
  if(tag.startsWith("%PDF-"))return end.includes("%%EOF")&&end.includes("startxref")?"PDF":"incomplete PDF";
  if(tag.startsWith("\x89PNG")) {
    try{
      const data=[];
      for(let pos=8;pos+12<=bytes.length;){
        const n=bytes.readUInt32BE(pos),name=bytes.toString("ascii",pos+4,pos+8);
        if(name==="IDAT")data.push(bytes.subarray(pos+8,pos+8+n));
        if(name==="IEND"){if(inflateSync(Buffer.concat(data)).length)return "PNG";break}
        pos+=12+n;
      }
    }catch{}
    return "incomplete PNG";
  }
  if(tag.startsWith("8BPS")&&bytes.length>26&&bytes.readUInt32BE(14)&&bytes.readUInt32BE(18))return "PSD";
  if(bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217)return "JPEG";
  if(tag.startsWith("GIF8")&&bytes.at(-1)===59)return "GIF";
  if(tag.startsWith("RIFF")&&tag.endsWith("WEBP"))return "WebP";
  if(tag.startsWith("BM")&&bytes.readUInt32LE(2)===bytes.length)return "BMP";
  if(tag.startsWith("II*\0")||tag.startsWith("MM\0*"))return "TIFF header";
  if(tag.startsWith("%!PS"))return "PostScript header";
  if(tag.startsWith("{\\rtf"))return "RTF header";
  if(bytes.includes("<svg")&&bytes.includes("</svg>"))return "SVG";
  if(bytes.includes("<table")||bytes.includes("<html"))return "HTML";
  if(tag.startsWith("\x1f\x8b"))return "gzip header";
  if(bytes.includes("<xmeml")||bytes.includes("<fcpxml"))return "timeline XML";
  try{JSON.parse(bytes.toString());return "JSON"}catch{}
  if(!bytes.includes(0)&&bytes.toString().includes("春の予定"))return "Japanese text";
  return "unclassified";
}

export async function inspectFiles(page,id,row,paint) {
  row.formats=[];
  const jobs=[];
  const add=(method,types,params=t=>({format:t,path:"原稿🌸."+t}))=>{
    for(const t of types.split(" "))jobs.push([method,t,params(t)]);
  };
  if(id==="gridcraft"){add("file.saveBytes","xlsx csv tsv json html",format=>({format}));add("file.exportPdf","pdf",()=>({}));}
  if(id==="deckcraft"){add("file.saveBytes","pptx deckcraft",format=>({format}));add("file.export","png jpeg outline rtf pdf gif");}
  if(id==="wordcraft"){add("file.exportPdf","pdf");add("file.exportPng","png");add("file.saveAs","docx odt rtf txt html");}
  if(id==="photocraft")add("app.save","psd png jpg gif tiff webp bmp tga pdf",t=>({path:"写真🌸."+t}));
  if(id==="figcraft")add("file.export","png jpg svg pdf webp xml fig",format=>({format}));
  if(id==="vectorcraft")add("document.export","svg svgz pdf ai png jpg webp gif png8 txt dxf eps emf wmf pict hpgl tiff bmp tga psd cmx vectorcraft template",format=>({format}));
  if(id==="effectcraft"){add("file.exportTimeline","xml fcpxml otio edl aaf omf",t=>({path:"時間."+t}));add("file.exportLottie","json lottie",t=>({path:"動き."+t}));}
  if(id==="filmcraft")add("file.exportInterchange","edl xml fcpxml otio aaf omf");
  if(id==="lightcraft"){
    add("export.contactSheet","pdf",()=>({path:"一覧.pdf"}));
    add("print.exportPdf","pdf",()=>({path:"印刷.pdf"}));
  }
  if(id==="pdfcraft")add("file.save","pdf",()=>({path:"書類.pdf"}));
  await page.evaluate(id=>{
    const canvas=document.querySelector("canvas");
    window.walkFiles=new Map();
    canvas.addEventListener(id+":save",e=>{
      const b=e.detail?.bytes;
      if (b)window.walkFiles.set(e.detail.name||"file",new Uint8Array(b));
    });
  },id);
  const downloads=[];
  const onDownload=download=>downloads.push(download.suggestedFilename());
  page.on("download",onDownload);
  for(const [name,format,params] of jobs) {
    const proof=await page.evaluate(async ({id,name,params})=>{
      const a=window[id];
      window.walkFiles.clear();
      try{
        const raw=await(name==="app.save"?a.request(name,params):a.execute?a.execute(name,params):a.command(name,JSON.stringify(params)));
        const reply=typeof raw==="string"?JSON.parse(raw):raw;
        const o=reply?.result??reply;
        const meta={ok:reply?.ok!==false,keys:Object.keys(o??{}).slice(0,12)};
        const s=o?.base64??o?.dataBase64??o?.data??o?.bytes;
        if(id!=="lightcraft"&&typeof s==="string"&&s.length>4&&s.length<16000000) {
          try{window.walkFiles.set("returned",Uint8Array.from(atob(s),x=>x.charCodeAt(0)))}catch{}
        }
        return meta;
      }catch(e){if(String(e).includes("No response to"))throw e;return {ok:false,error:String(e).slice(0,155)}}
    },{id,name,params});
    await paint();
    const result=await page.evaluate(()=>{
      const [filename,b]=[...window.walkFiles].at(-1)??[];
      if(!b)return {};
      let text="";
      if(b.length<12000000)for(let i=0;i<b.length;i+=32000)text+=String.fromCharCode(...b.subarray(i,i+32000));
      return {filename,bytes:b.length,data:btoa(text)};
    });
    const data=result.data;
    delete result.data;
    const record={name,format,...proof,...result,structure:data?check(Buffer.from(data,"base64")):"no bytes"};
    row.formats.push(record);
    if(id==="lightcraft") {
      assert.deepEqual(downloads, [], "The hosted panel must receive lightcraft:save instead of a download");
      console.log("Photo library host save event",record);
      assert.equal(record.ok,true);
      assert.equal(record.filename,params.path);
      assert.equal(record.structure,"PDF");
      const alive=await page.evaluate(async()=>JSON.parse(await window.lightcraft.command("engine.commands","{}")));
      assert.ok((alive.commands??alive).length>0,"the library keeps answering after the export");
    }
    if(id==="deckcraft"&&name==="file.saveBytes"&&data){
      record.reopen=await page.evaluate(async ({data,format})=>{
        const out=[];
        for(const [kind,value] of [["valid",data],["empty",""],["other",btoa("text")],["partial",data.slice(0,80)]]){
          try{const r=await window.deckcraft.execute("file.openBytes",{name:"資料🌸."+format,data:value});out.push([kind,r?.ok===false?"refused":"returned"])}
          catch{out.push([kind,"refused"])}
        }
        return out;
      },{data,format});
    }
    await page.keyboard.press("Escape");
  }
  page.off('download',onDownload);
}

export async function walkActions(page,id,row,paint,phase) {
  const ids=references(id);
  const api=await page.evaluate(async id=>{
    let r;
    try{r=await window[id]?.commands?.();if(typeof r==="string")r=JSON.parse(r)}catch{return []}
    const listing=r?.result??r;
    const a=Array.isArray(listing)?listing:listing?.commands;
    if(!Array.isArray(a))return [];
    return a.map(c=>({id:c.id??c.name,shortcut:c.shortcut,enabled:c.enabled}));
  },id);
  const catalog=new Map(api.map(c=>[c.id,c]));
  const results=[];
  row[phase]=results;
  for(const name of ids) {
    if(!catalog.has(name)){results.push([name,"not in catalog"]);continue}
    const spec=catalog.get(name);
    if (process.env.PANEL_PROGRESS) console.log(phase, name);
    if(/^(app\.(artcraft|discord|website|github|quit|artcraft|showInFolders|checkForUpdates)|help\.|sign\.|voiceover\.|renderQueue\.render|file\.(restore|backup|reveal|openRecent|clearRecent)|engine\.|review\.readAloud)/i.test(name)){
      results.push([name,"outside offline walk"]);continue;
    }
    let how="command";
    const k=spec.shortcut;
    if(typeof k==="string"&&/^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|F[1-9]|Delete|Escape|Enter)$/.test(k)&&!["Ctrl+W","Ctrl+Q","Ctrl+P","Ctrl+T","Ctrl+R"].includes(k)){
      await page.keyboard.press(k.replace("Ctrl+","Control+"));
      how="key "+k;
      await page.keyboard.press("Escape");
    }
    const answer=await page.evaluate(async ({id,name})=>{
      const a=window[id];
      try{
        const raw=await(a.execute?a.execute(name,{}):a.command(name,"{}"));
        const r=typeof raw==="string"?JSON.parse(raw):raw;
        return r?.ok===false?"refused":"returned";
      }catch(e){if(String(e).includes("No response to"))throw e;return "refused"}
    },{id,name});
    results.push([name,how,answer,spec.enabled]);
    await page.keyboard.press("Escape");
  }
  await paint();
}

/** Use the same cell dimensions and ordered controls as the repository's Quiet bars. */
export async function pressBar(page,id,row,paint,phase) {
  const dir="vendor/craft/"+id+"/patches";
  const source=readdirSync(dir).filter(f=>f.includes("quiet")).map(f=>readFileSync(dir+"/"+f,"utf8")).join("\n");
  const shared=source.match(/\+const BAR: [^\n]+\n([\s\S]*?)\n\+\];/);
  const items=shared?shared[1].split("\n").map(line=>line.match(/\((?:Cell|Item|Tool)::(.+), (?:\d+|parts::GAP_ITEM)\),/)?.[1]).filter(Boolean):[];
  if(id==="figcraft")items.push("select","frame","shape","pen","text","image","comment","Gap","assets","more");
  if(id==="lightcraft")for(const item of ["BeforeAfter","Film"])if(items.includes(item))items.splice(items.indexOf(item),1);
  while (items.at(-2)==="Gap"&&items.length>2&&id==="lightcraft")items.splice(items.length-2,1);
  let x=0,first=true;
  const cells=[];
  for(const name of items){
    if(name==="Gap"){x+=11;first=true;continue;}
    if(!first)x+=2;
    cells.push([name,x+15]);
    x+=30;
    first=false;
  }
  const {width,height}=page.viewportSize();
  let y=height-85;
  if(["effectcraft","filmcraft"].includes(id)){
    const png=await page.screenshot();
    y=await page.evaluate(async src=>{
      const img=await createImageBitmap(await(await fetch(src)).blob());
      const c=new OffscreenCanvas(img.width,img.height);
      const ctx=c.getContext("2d");ctx.drawImage(img,0,0);
      const d=ctx.getImageData(0,0,img.width,img.height).data;
      let best=-1,cy=0;
      for(let y=200;y<img.height-100;y++){
        let n=0;
        for(let x=img.width/2-145;x<img.width/2+145;x++){
          const i=4*(y*img.width+x);
          if(d[i]<120&&d[i+1]<120&&d[i+2]<120)n++;
        }
        if(n>best&&n<126&&d[4*(y*img.width+img.width/2-100)]>210){best=n;cy=y}
      }
      return cy;
    },"data:image/png;base64,"+png.toString("base64"));
  }
  row[phase]=[];
  if(y<=0)return;
  for(const [name,dx] of cells){
    if (name==="Voice") continue;
    const at=Math.round((width-x)/2+dx);
    await page.mouse.click(at,y);
    await paint();
    row[phase].push({name,x:at,y});
    await page.keyboard.press("Escape");
    await paint();
  }
}

/** Send each saved document back through the same page event used by the host.
 * Clear the old contents first so an ignored open cannot pass as a good import. */
export async function reopenJapaneseDocuments(page, row, shot) {
  row.documents = [];
  for (const format of ["docx", "odt", "rtf", "txt"]) {
    const result = await page.evaluate(async format => {
      const canvas = document.querySelector("canvas");
      const execute = (command, args) => window.wordcraft.execute(command, args);
      const paint = async () => {
        for (let i = 0; i < 18; i++) await new Promise(requestAnimationFrame);
      };
      const save = async type => {
        let bytes;
        const capture = event => {
          if (event.detail?.bytes) bytes = new Uint8Array(event.detail.bytes);
        };
        canvas.addEventListener("wordcraft:save", capture);
        try {
          await execute("file.saveAs", { path: "原稿." + type, format: type });
          for (let frame = 0; frame < 18 && !bytes; frame++) await new Promise(requestAnimationFrame);
          if (!bytes?.length) throw new Error("Missing wordcraft:save for " + type);
          return bytes;
        } finally {
          canvas.removeEventListener("wordcraft:save", capture);
        }
      };
      await execute("document.setText", { text: "春の予定　東京の森と山　あいうえお　カタカナ" });
      const bytes = await save(format);
      await execute("document.setText", { text: "Before" });
      if (!new TextDecoder().decode(await save("txt")).includes("Before")) throw new Error("Old text still on screen");
      const name = "資料🌸." + format;
      canvas.dispatchEvent(new CustomEvent("wordcraft:open", { detail: { name, bytes: bytes.buffer } }));
      await paint();
      const text = new TextDecoder().decode(await save("txt"));
      return { format, size: bytes.length, restored: ["春の予定", "東京の森と山", "あいうえお", "カタカナ"].every(s => text.includes(s)) };
    }, format);
    row.documents.push(result);
    console.log("Japanese document reopen", result);
    await shot("open-" + format);
  }
  for (const result of row.documents) assert.ok(result.restored, result.format);
}
