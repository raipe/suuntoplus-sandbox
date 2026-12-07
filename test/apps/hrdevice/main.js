// Test app for suuntoplus-sandbox: a BLE heart rate sensor. A state machine driven by evaluate(): the BLE
// handler only records what happened, evaluate() takes the next step.
var CONNECT = 0, REGISTER = 2, ENABLE = 3, RUNNING = 4, LOST = 5, WAIT = 99;
var state = CONNECT;
var registered = 0;
var conn;
var hr = 0;
// Heart Rate service 0x180D and Heart Rate Measurement 0x2A37, little-endian, in the Bluetooth base UUID.
var SERVICE = [0xFB, 0x34, 0x9B, 0x5F, 0x80, 0x00, 0x00, 0x80, 0x00, 0x10, 0x00, 0x00, 0x0D, 0x18, 0x00, 0x00];
var MEASUREMENT = [0xFB, 0x34, 0x9B, 0x5F, 0x80, 0x00, 0x00, 0x80, 0x00, 0x10, 0x00, 0x00, 0x37, 0x2A, 0x00, 0x00];

var onBle = function (ch, ev, data) {
  if (ev === 100) state = registered ? ENABLE : REGISTER;
  else if (ev === 107) { registered = 1; state = ENABLE; }
  else if (ev === 109) state = RUNNING;
  else if (ev === 106) hr = (data[0] & 1) ? data[1] | (data[2] << 8) : data[1];
  else if (ev === 101) state = LOST;
};

function onLoad(input, output) {
  output.con = 0;
  output.hr = 0;
}

function evaluate(input, output) {
  if (state === CONNECT) {
    conn = appConn.connect(enabledZappId, onBle, [3, 0x0D, 0x18]);
    state = WAIT;
  } else if (state === REGISTER) {
    appConn.regUuid(conn, 0, SERVICE, MEASUREMENT);
    state = WAIT;
  } else if (state === ENABLE) {
    appConn.enaCharNotf(conn, 0);
    state = WAIT;
  } else if (state === RUNNING) {
    output.con = 1;
    output.hr = hr;
  } else if (state === LOST) {
    output.con = 0;
    state = WAIT;
  }
}

function getUserInterface() {
  return { template: 't' };
}
