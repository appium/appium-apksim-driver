package dev.example.simcheck

import android.os.Bundle
import android.view.MotionEvent
import kotlin.math.hypot
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.*
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private val status = mutableStateOf("Ready")
    private var initialSpan = 0f
    private var pinch: String? = null

    // Observe both fingers before the scrolling list can consume their motion.
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) pinch = null
        if (event.pointerCount == 2) {
            val span = hypot(event.getX(1) - event.getX(0), event.getY(1) - event.getY(0))
            when (event.actionMasked) {
                MotionEvent.ACTION_POINTER_DOWN -> initialSpan = span
                MotionEvent.ACTION_POINTER_UP -> pinch = when {
                    span > initialSpan -> "Pinch open"
                    span < initialSpan -> "Pinch close"
                    else -> "Unchanged span"
                }
            }
        }
        val handled = super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP) pinch?.let { status.value = it }
        return handled
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { Screen(status) }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun Screen(result: MutableState<String>) {
    var text by remember { mutableStateOf("") }
    var status by result
    val keyboard = LocalSoftwareKeyboardController.current
    Column(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }.padding(16.dp)) {
        BasicText(status, Modifier.testTag("status").height(40.dp))
        BasicTextField(text, { text = it }, singleLine = true,
            modifier = Modifier.fillMaxWidth().height(56.dp).testTag("editor")
                // ApkSim requests dismissal via Escape because Back can close the activity.
                .onPreviewKeyEvent { event ->
                    if (event.key != Key.Escape || event.type != KeyEventType.KeyDown) {
                        false
                    } else {
                        keyboard?.hide()
                        true
                    }
                }
                .background(Color.LightGray).padding(12.dp))
        BasicText("Submit", Modifier.fillMaxWidth().height(52.dp).testTag("submit")
            .semantics { contentDescription = "Send" }
            .clickable { status = "Sent: $text" }.padding(12.dp))
        LazyColumn(Modifier.fillMaxWidth().height(440.dp).testTag("list")) {
            items(60) { i ->
                BasicText("Row $i", Modifier.fillMaxWidth().height(64.dp).testTag("row$i")
                    .clickable { status = "Selected $i" }.padding(12.dp))
            }
        }
    }
}
