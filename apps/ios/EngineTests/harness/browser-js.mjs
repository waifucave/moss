// Both engine workflows run the plugin's pinned js kernel with its real built-in socket and page helpers.
// The script is fixed here, never supplied by a page or a control request.
import { createInterface } from "node:readline";
import { Sky } from "../../../../plugins/moss/plugins/opensky-browser/runtime/src/sky.mjs";
import { createReplSession } from "../../../../plugins/moss/plugins/opensky-browser/runtime/src/repl/session.mjs";

const runtime = await createReplSession(new Sky({ platform: "linux" }), { host: "moss", browserOnly: true, extension: false });
const meta = { "moss/session": process.argv[2] };
async function js(code, picture = false) {
  // The kernel carries declarations at column zero into the next js call.
  const r = await runtime.eval(code.replace(/^        /gm, ""), { meta });
  if (r.isError) throw new Error(r.text.split("\n")[0].replace(/https?:\S+/g, "page").slice(0, 180));
  if (picture) {
    const bytes = Buffer.from(r.images[0]?.bytes ?? []);
    if (bytes.length < 1024 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("Missing PNG from the tab");
  }
}

async function row(step) {
  switch (step) {
    case "open":
      await js(`
        const browser = await cua.browsers.get("builtin");
        const tab = await browser.tabs.new("http://127.0.0.1:8794/");
        const check = (v, what) => { if (!v) throw new Error(what); };
        check((await tab.snapshot()).includes("Add stop"), "Read the controls");
      `);
      break;
    case "act":
      await js(`
        await tab.click({selector:"#stop"});
        await tab.type("Harbour");
        await tab.press("Backspace");
        await tab.type("r");
        await tab.click({selector:"#add"});
        await tab.wait({selector:"#added"});
        check((await tab.content()).includes(">Harbour<"), "Typed stop");
        await tab.scroll({x:100, y:200, deltaY:360});
        await tab.wait({selector:"body[data-scrolled]"});
        const shot = await tab.screenshot();
        check(shot.width > 0 && shot.height > 0, "Picture size");
      `, true);
      console.error("OpenSky js on the phone: input, scroll and PNG passed");
      await js(`
        await tab.goto("http://127.0.0.1:8794/next");
        await tab.back();
        check((await tab.url()).endsWith("/"), "Back to the route");
        await tab.forward();
        check((await tab.url()).endsWith("/next"), "Forward to the map");
        await tab.reload();
        check((await tab.content()).includes("Saturday walk"), "Read after reload");
      `);
      break;
    case "held":
      await js(`
        let held = false;
        try { await tab.click({selector:"#save"}); } catch (e) { held = /person is using|held|give it back/i.test(e.message); }
        check(held, "A held tab waits for the person");
      `);
      break;
    // Opened, read and closed at once, over and over: each in a js call of its own.
    case "again":
      for (let n = 0; n < 3; n++) {
        await js(`
        {
          const browser = await cua.browsers.get("builtin");
          const tab = await browser.tabs.new("http://127.0.0.1:8794/");
          if (!(await tab.snapshot()).includes("Add stop")) throw new Error("Read the controls");
          await tab.close();
        }
        `);
      }
      break;
    case "finish":
      await js(`
        await tab.click({selector:"#save"});
        await tab.wait({selector:"#saved"});
        check((await tab.content()).includes(">Saved<"), "Click after give back");
        await tab.close();
      `);
      break;
    default: throw new Error("Unknown browser row");
  }
}

try {
  for await (const step of createInterface({ input: process.stdin })) {
    try {
      await row(step);
      console.log("ok");
    } catch (error) {
      console.log("failed: " + error.message.split("\n")[0].slice(0, 200));
      break;
    }
  }
} finally { await runtime.close(); }
