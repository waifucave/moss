import re,sys
f=sys.argv[1]; s=open(f).read()
def r(a,b,n=1):
    global s
    assert s.count(a)>=1,a; s=s.replace(a,b)
r('type Doc = Pick<','const T = (w: string): void => { const g = globalThis as unknown as { __kt?: string[] }; (g.__kt ??= []).push(`${Date.now() % 1_000_000} ${w}`); };\n\ntype Doc = Pick<')
r('    return this.o.ask({ ...m, by:','    if (m.op !== "kept-find") T(`${m.op} ${"id" in m ? String(m.id).slice(0, 4) : ""}`);\n    return this.o.ask({ ...m, by:')
r('...(this.#tab !== undefined ? { tab: this.#tab } : {}) } }, bytes);','...(this.#tab !== undefined ? { tab: this.#tab } : {}) } }, bytes).then((a) => { T(`answer ${m.op} ${JSON.stringify(a.msg).slice(0, 160)}`); return a; }, (e: unknown) => { T(`failed ${m.op} ${String(e).slice(0, 80)}`); throw e; });')
r('    this.#unsaved = unsaved;\n','    T(`unsaved ${unsaved}`);\n    this.#unsaved = unsaved;\n')
r('      const got = await this.o.take();\n','      T("take");\n      const got = await this.o.take();\n      T(`taken ${got?.bytes.length} ${got?.tookMs} was=${got?.was?.slice(0, 6)}`);\n')
r('    } catch {\n      // No channel','    } catch (e) {\n      T(`copy failed ${String(e).slice(0, 120)}`);\n      // No channel')
r('  dispose(): void {\n','  dispose(): void {\n    T("dispose");\n')
r('  place(tab: string | undefined, disk: boolean): void {\n','  place(tab: string | undefined, disk: boolean): void {\n    T(`place ${tab} ${disk}`);\n')
open(f,'w').write(s)
