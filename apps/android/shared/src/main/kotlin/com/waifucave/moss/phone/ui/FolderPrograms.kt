package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.*
import androidx.compose.runtime.*
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.HostRequest
import org.json.JSONObject

@Composable
internal fun FolderPrograms(client: EngineClient, session: String, op: SheetOperation) {
    var programs by remember(client, session) { mutableStateOf(emptyList<Pair<String, String>>()) }
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(client, session) {
        programs = workReply {
            client.host(HostRequest("session.programs") { result, visible ->
                val rows = result.getJSONArray("programs")
                List(rows.length()) { i ->
                    val program = rows.getJSONObject(i)
                    program.getString("id") to visible(program.getString("name"))
                }
            })
        }.orEmpty()
    }
    if (programs.isNotEmpty()) Box {
        TextButton({ menu = true }, enabled = !op.busy) { Text(phoneText("Open in")) }
        DropdownMenu(menu, { menu = false }) {
            programs.forEach { (id, name) ->
                DropdownMenuItem({ Text(name) }, {
                    menu = false
                    op.run(phoneText("Couldn’t open this folder")) {
                        client.host(HostRequest("session.folderOpen", JSONObject().put("id", session).put("program", id)) { _, _ -> Unit })
                    }
                })
            }
        }
    }
}
