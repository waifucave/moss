package com.waifucave.moss.phone.browser

import android.webkit.WebView
import androidx.webkit.JavaScriptExecutionException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewOutcomeReceiver
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * A named world per WebView. Only that world's main frame can answer an evaluation. No Java object,
 * listener or command handler is installed in the site's world. Replies carry JSON values only.
 */
internal class BrowserScripts(web: WebView) {
    private var frame: JavaScriptReplyProxy? = null
    private var sequence = 0L
    private var waiting: CompletableDeferred<JSONObject>? = null

    init {
        val world = WebViewCompat.getExecutionWorld(web, "moss-browser-attach")
        val origins = setOf("*")
        WebViewCompat.addWebMessageListener(web, "mossResult", origins, world) { _, message, _, main, sender ->
            if (main) {
                val text = message.data
                if (text == "document") {
                    frame = sender
                } else if (frame != null && text != null) {
                    val result = runCatching { JSONObject(text) }.getOrNull()
                    if (result != null && result.optLong("id") == sequence) waiting?.complete(result)
                }
            }
        }
        WebViewCompat.addJavaScriptOnEvent(web, """
            if (window === top) {
              mossResult.postMessage('document');
              addEventListener('pageshow', () => mossResult.postMessage('document'));
            }
        """.trimIndent(), WebViewCompat.INJECTION_EVENT_DOCUMENT_START, origins, world)
    }

    fun reset(why: BrowserFailure = BrowserFailure("app_failed", "The page changed.")) {
        frame = null
        waiting?.completeExceptionally(why)
    }

    suspend fun evaluate(expression: String): JSONObject {
        val sender = frame ?: throw BrowserFailure("app_failed", "The page hasn't loaded yet.")
        val answer = CompletableDeferred<JSONObject>()
        waiting = answer
        val id = ++sequence
        // executeJavaScript itself need not wait for promises. Post the value once the expression settles.
        try {
            sender.executeJavaScript("""
                (async () => {
                  try {
                    const value = await (
                      $expression
                    );
                    mossResult.postMessage(JSON.stringify({id:$id, result:{type:typeof value, value}}));
                  } catch {
                    mossResult.postMessage(JSON.stringify({id:$id, exceptionDetails:{text:"The page's script failed."}}));
                  }
                })();
                true
            """.trimIndent(), object : WebViewOutcomeReceiver<String, JavaScriptExecutionException> {
                // This only acknowledges dispatch. The isolated world posts the resolved value above.
                override fun onResult(result: String) = Unit
                override fun onError(error: JavaScriptExecutionException) {
                    answer.complete(json("exceptionDetails" to json("text" to "The page's script failed.")))
                }
            })
            return withTimeoutOrNull(15_000) { answer.await() }
                ?: throw BrowserFailure("app_failed", "The page in this tab didn't answer in time: a script of its own may be running without end. Close the tab, or open another one.")
        } finally { waiting = null }
    }

    suspend fun input(method: String, p: JSONObject): JSONObject {
        val result = evaluate("($INPUT)(" + JSONObject.quote(method) + "," + p.toString() + ")")
        val problem = result.optJSONObject("result")?.optString("value", "failed") ?: "failed"
        when (problem) {
            "ok" -> return JSONObject()
            "secure" -> throw BrowserFailure("method_refused", "The person types into a password or secret field themselves.")
            "unsupported" -> throw BrowserFailure("method_refused", "That input isn't supported on the phone.")
            else -> throw BrowserFailure("app_failed", "The page couldn't take that input.")
        }
    }

    companion object {
        // The same input as PhoneDevTools.swift: script events in CSS coordinates, with the site's normal handlers.
        private val INPUT = """
            (method, p) => {
              const {type, x, y, key, code, text} = p;
              if (method === 'Input.dispatchMouseEvent') {
                let el = document.elementFromPoint(x, y);
                while (el?.shadowRoot) {
                  const inner = el.shadowRoot.elementFromPoint(x,y);
                  if (!inner || inner === el) break;
                  el = inner;
                }
                if (!el) return 'miss';
                const init = {bubbles:true, cancelable:true, composed:true, view:window, clientX:x, clientY:y,
                  button:p.button==='right'?2:p.button==='middle'?1:0, buttons:p.buttons || 0, detail:p.clickCount || 0};
                const fire = t => el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t,init));
                if (type === 'mouseMoved') { fire('pointermove'); fire('mousemove'); }
                else if (type === 'mousePressed') {
                  window.__mossPress = el;
                  fire('pointerdown'); fire('mousedown'); el.focus?.({preventScroll:true});
                } else if (type === 'mouseReleased') {
                  fire('pointerup'); fire('mouseup');
                  const down = window.__mossPress; window.__mossPress = null;
                  if (down && (down.contains(el) || el.contains(down))) {
                    if (init.button === 2) fire('contextmenu');
                    else if (init.button === 1) fire('auxclick');
                    else { fire('click'); if (p.clickCount >= 2) fire('dblclick'); }
                  }
                } else if (type === 'mouseWheel') {
                  const dx = p.deltaX || 0, dy = p.deltaY || 0;
                  if (el.dispatchEvent(new WheelEvent('wheel',{...init, deltaX:dx,deltaY:dy}))) {
                    let s = el;
                    while (s && s !== document.body && s !== document.documentElement) {
                      const style = getComputedStyle(s);
                      if (dy && s.scrollHeight > s.clientHeight && /auto|scroll/.test(style.overflowY) ||
                          dx && s.scrollWidth > s.clientWidth && /auto|scroll/.test(style.overflowX)) break;
                      s = s.parentElement;
                    }
                    (s && s !== document.body && s !== document.documentElement ? s : window).scrollBy(dx,dy);
                  }
                } else return 'unsupported';
                return 'ok';
              }
              let el = document.activeElement || document.body;
              while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
              const tokens = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
              if (el.type === 'password' || el.type === 'file' || el.tagName === 'IFRAME' ||
                  tokens.some(t => ['current-password','new-password','one-time-code','cc-number','cc-csc',
                    'cc-exp','cc-exp-month','cc-exp-year'].includes(t))) return 'secure';
              if (method === 'Input.insertText') return document.execCommand('insertText',false,text) ? 'ok' : 'miss';
              const name = {keyDown:'keydown',rawKeyDown:'keydown',keyUp:'keyup',char:'keypress'}[type];
              if (!name) return 'unsupported';
              const go = el.dispatchEvent(new KeyboardEvent(name,{key,code,bubbles:true,cancelable:true,composed:true,
                altKey:!!(p.modifiers&1),ctrlKey:!!(p.modifiers&2),metaKey:!!(p.modifiers&4),shiftKey:!!(p.modifiers&8)}));
              if (go && name === 'keydown') {
                if (key === 'Enter') {
                  if (el.tagName === 'TEXTAREA' || el.isContentEditable) document.execCommand('insertLineBreak');
                  else if (el.form) el.form.requestSubmit();
                } else if (text) document.execCommand('insertText',false,text);
                else if (key === 'Backspace') document.execCommand('delete');
                else if (key === 'Delete') document.execCommand('forwardDelete');
              }
              return 'ok';
            }
        """.trimIndent()
    }
}
