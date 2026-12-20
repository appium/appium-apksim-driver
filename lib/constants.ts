/**
 * Defines shared protocol identifiers, capability constraints, command
 * mappings and limits. Keep session state and the code that applies these
 * rules in the modules that implement the corresponding commands.
 *
 * @module constants
 */

import {util} from 'appium/support.js';

export const APP_STATE = {
  NOT_INSTALLED: 0,
  NOT_RUNNING: 1,
  FOREGROUND: 4,
} as const;

export const WEBVIEW_RUNNER = 'io.appium.apksim.test/io.appium.apksim.WebViewRunner';
export const NATIVE_CONTEXT = 'NATIVE_APP';
export const WEBVIEW_PREFIX = 'WEBVIEW_';
export const ELEMENT_KEY = util.W3C_WEB_ELEMENT_IDENTIFIER;
export const MAX_ELEMENT_REFERENCES = 1000;
export const MAX_ACTION_DURATION_MS = 5000;
export const MAX_WINDOW_DIMENSION = 4096;
export const LOGCAT_LINES = 500;
// PNG signature followed by the mandatory 13-byte IHDR chunk's length and type.
export const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
export const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

// Skip pngjs's per-row filter search. Use zlib's default strategy for UI color runs.
export const CROP_PNG_OPTIONS = {filterType: 0, deflateStrategy: 0, deflateLevel: 6} as const;
export const MAX_XPATH_LENGTH = 16384;
export const MAX_RESPONSE_BYTES = 32 * util.MiB;

export const SOCKET_IDLE_MS = 10;
export const SOCKET_MAX_AGE_MS = 40;
export const SOCKET_TIMEOUT_MS = 10000;
export const WEBVIEW_REPLY_GRACE_MS = 1000;
export const WEBVIEW_SCRIPT_TIMEOUT_MS = 30000;
export const WEBVIEW_PROTOCOL_VERSION = '2';
export const WEBVIEW_HANDSHAKE_TIMEOUT_MS = 3000;
export const CLI_TIMEOUT_MS = 30000;
export const LAUNCH_TIMEOUT_MS = 45000;
export const LAUNCH_COMMAND_TIMEOUT_MS = 1500;
export const DEFAULT_APP_WAIT_MS = 20000;
export const EDITOR_FOCUS_TIMEOUT_MS = 4000;
export const KEYBOARD_HIDE_TIMEOUT_MS = 500;
export const POLL_INTERVAL_MS = 100;

export const CAPABILITY_CONSTRAINTS = {
  apksimInstance: {presence: true, isString: true},
  appPackage: {isString: true},
  appActivity: {isString: true},
  appWaitPackage: {isString: true},
  appWaitActivity: {isString: true},
  appWaitDuration: {isNumber: true},
  autoLaunch: {isBoolean: true},
  apksimProfile: {isString: true},
  apksimWindow: {isBoolean: true},
  apksimNightMode: {isBoolean: true},
  apksimSensorPose: {isString: true},
  apksimWebViewRunner: {isBoolean: true},
  apksimWebView: {isBoolean: true},
} as const;

export const RECORDING_DEFAULT_SECONDS = 180;
export const RECORDING_MAX_SECONDS = 1800;
export const RECORDING_READY_MS = 30000;
export const RECORDING_STOP_MS = 10000;
export const HEADLESS_FPS = 2;
export const WINDOW_FPS = 15;

const uploadParams = ['remotePath', 'user', 'pass', 'method', 'headers', 'fileFieldName', 'formFields'] as const;

const pinchParams = {
  required: ['percent'],
  optional: ['elementId', 'left', 'top', 'width', 'height', 'speed'],
} as const;

const appParams = {required: ['appId']} as const;

export const EXECUTE_METHOD_MAP = {
  'mobile: activateApp': {command: 'activateApp', params: appParams},
  'mobile: terminateApp': {command: 'terminateApp', params: {...appParams, optional: ['timeout']}},
  'mobile: queryAppState': {command: 'queryAppState', params: appParams},
  'mobile: isAppInstalled': {command: 'isAppInstalled', params: appParams},
  'mobile: hideKeyboard': {command: 'hideKeyboard'},
  'mobile: isKeyboardShown': {command: 'isKeyboardShown'},
  'mobile: pinchOpenGesture': {command: 'mobilePinchOpenGesture', params: pinchParams},
  'mobile: pinchCloseGesture': {command: 'mobilePinchCloseGesture', params: pinchParams},
  'mobile: startRecordingScreen': {
    command: 'mobileStartRecordingScreen',
    params: {optional: ['videoSize', 'timeLimit', 'bitRate', 'forceRestart', 'bugReport', ...uploadParams]},
  },
  'mobile: stopRecordingScreen': {
    command: 'mobileStopRecordingScreen',
    params: {optional: uploadParams},
  },
  'mobile: getCurrentActivity': {command: 'getCurrentActivity'},
  'mobile: getCurrentPackage': {command: 'getCurrentPackage'},
} as const;

export const SENSOR_POSES = ['portrait', 'reverse-portrait', 'landscape', 'reverse-landscape', 'flat', 'face-down'];

export const DEVICE_PROFILES = ['phone', 'phone-bars', 'phone-small', 'foldable', 'tablet', 'tv', 'wear', 'auto'];

export const NATIVE_STRATEGIES = ['id', 'class name', 'accessibility id', 'xpath'];

export const SPECIAL_KEYS = new Map([
  ['\uE003', 'DEL'],
  ['\uE004', 'TAB'],
  ['\uE006', 'ENTER'],
  ['\uE007', 'ENTER'],
  ['\uE00C', 'ESCAPE'],
  ['\uE00D', 'SPACE'],
  ['\uE012', 'DPAD_LEFT'],
  ['\uE013', 'DPAD_UP'],
  ['\uE014', 'DPAD_RIGHT'],
  ['\uE015', 'DPAD_DOWN'],
  ['\uE017', 'FORWARD_DEL'],
]);

export const CLASS_NAMES = new Map([
  ['com.android.internal.policy.DecorView', 'android.widget.FrameLayout'],
  // UA2 reports the accessibility class of toolbar actions.
  ['androidx.appcompat.view.menu.ActionMenuItemView', 'android.widget.Button'],
  ['androidx.compose.ui.platform.AndroidComposeView', 'android.view.View'],
]);
export const ATTRIBUTE_ALIASES = new Map([
  ['name', 'text'],
  ['classname', 'class'],
  ['contentdescription', 'content-desc'],
  ['resourceid', 'resource-id'],
  ['longclickable', 'long-clickable'],
  ['importantforaccessibility', 'important-for-accessibility'],
  ['a11y-important', 'important-for-accessibility'],
  ['screenreaderfocusable', 'screen-reader-focusable'],
]);

// XML 1.0 excludes some controls and unpaired surrogates. The Unicode flag
// keeps supplementary characters intact. Raw WebDriver attributes stay unchanged.
export const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u;
export const INVALID_XML_CHARS = new RegExp(INVALID_XML.source, 'gu');
export const XML_ESCAPES = new RegExp(INVALID_XML.source + '|[&<>"\\n\\r\\t]', 'gu');

export const XML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\n': '&#10;',
  '\r': '&#13;',
  '\t': '&#9;',
};

// Only inspect function calls on a repeat lookup. XPath can depend on time
// or call extension functions even if the UI has not changed.
export const STABLE_XPATH_FUNCTIONS = new Set([
  'contains',
  'starts-with',
  'ends-with',
  'matches',
  'lower-case',
  'upper-case',
  'normalize-space',
  'position',
  'last',
  'not',
  'count',
  'string',
]);
