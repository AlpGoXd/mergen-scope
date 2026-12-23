// Measures the voltage on GPIO6 of an ESP32-C5 and sends it over USB serial.
// Goes with examples/plugins/esp32-voltage.plugin.js. Works on both USB sockets of the DevKit.
//
// GPIO6 takes 0 to 3.3 V only. GPIO8 gives a 5 Hz square wave: join the two pins to see it.
//
//   id                      answers  MERGEN-VOLTAGE 1.0
//   capture <rate> <points> answers  DATA <points>, then 2 bytes per point (millivolts, low byte first), then END <microseconds>
//   stop                    ends a running capture

const int INPUT_PIN = 6;
const int TEST_PIN = 8;
const size_t BLOCK = 128;

#if ARDUINO_USB_CDC_ON_BOOT
#define usbSocket HWCDCSerial
#else
HWCDC usbSocket;
#endif

void capture(Stream &port, uint32_t rate, uint32_t points) {
  static uint8_t block[BLOCK * 2];
  const uint32_t blockPoints = constrain(rate / 20, 1, BLOCK);
  const uint64_t started = esp_timer_get_time();
  size_t used = 0;
  port.printf("DATA %lu\n", (unsigned long)points);
  for (uint32_t i = 0; i < points; i++) {
    const uint64_t due = started + (uint64_t)i * 1000000 / rate;
    while ((uint64_t)esp_timer_get_time() < due) {
      if (due - esp_timer_get_time() > 3000) delay(1);
    }
    const uint16_t millivolts = analogReadMilliVolts(INPUT_PIN);
    block[used++] = millivolts & 0xff;
    block[used++] = millivolts >> 8;
    if (used == blockPoints * 2 || i + 1 == points) {
      port.write(block, used);
      used = 0;
      if (port.available()) return;  // "stop" or another command
    }
  }
  port.printf("END %llu\n", (unsigned long long)(esp_timer_get_time() - started));
}

void answer(Stream &port) {
  if (!port.available()) return;
  String line = port.readStringUntil('\n');
  line.trim();
  unsigned long rate = 0, points = 0;
  if (line == "id") {
    port.println("MERGEN-VOLTAGE 1.0");
  } else if (sscanf(line.c_str(), "capture %lu %lu", &rate, &points) == 2
             && rate >= 1 && rate <= 4000 && points >= 1 && points <= 20000) {
    capture(port, rate, points);
  } else if (line.length() && line != "stop") {
    port.println("ERROR unknown command");
  }
}

void setup() {
  Serial0.begin(115200);  // socket marked UART
  usbSocket.setTxBufferSize(4096);
  usbSocket.begin();      // socket marked USB
  ledcAttach(TEST_PIN, 5, 14);
  ledcWrite(TEST_PIN, 1 << 13);
}

void loop() {
  answer(Serial0);
  answer(usbSocket);
}
