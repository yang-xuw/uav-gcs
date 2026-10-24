// Generated from MAVLink wire decoding. Update with UPDATE_TUNING_TELEMETRY=1 cargo test tuning_telemetry_fixture.
import type { DecodedMessage } from '@src/models/session';

export const tuningTelemetryMessages = [
  {
    "sessionId": "tuning",
    "messageKey": "ATTITUDE/2/1",
    "messageName": "ATTITUDE",
    "timestampMs": 100000,
    "fields": [
      {
        "kind": "string",
        "key": "type",
        "value": "ATTITUDE"
      },
      {
        "kind": "number",
        "key": "time_boot_ms",
        "value": 1000.0
      },
      {
        "kind": "number",
        "key": "roll",
        "value": 0.10000000149011612
      },
      {
        "kind": "number",
        "key": "pitch",
        "value": -0.20000000298023224
      },
      {
        "kind": "number",
        "key": "yaw",
        "value": 3.119999885559082
      },
      {
        "kind": "number",
        "key": "rollspeed",
        "value": 0.30000001192092896
      },
      {
        "kind": "number",
        "key": "pitchspeed",
        "value": -0.4000000059604645
      },
      {
        "kind": "number",
        "key": "yawspeed",
        "value": 0.5
      }
    ],
    "meta": {
      "messageId": 30,
      "systemId": 2,
      "componentId": 1,
      "packetSequence": 0
    }
  },
  {
    "sessionId": "tuning",
    "messageKey": "ATTITUDE_QUATERNION/2/1",
    "messageName": "ATTITUDE_QUATERNION",
    "timestampMs": 100001,
    "fields": [
      {
        "kind": "string",
        "key": "type",
        "value": "ATTITUDE_QUATERNION"
      },
      {
        "kind": "number",
        "key": "time_boot_ms",
        "value": 1001.0
      },
      {
        "kind": "number",
        "key": "q1",
        "value": 1.0
      },
      {
        "kind": "number",
        "key": "q2",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "q3",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "q4",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "rollspeed",
        "value": 0.20000000298023224
      },
      {
        "kind": "number",
        "key": "pitchspeed",
        "value": 0.30000001192092896
      },
      {
        "kind": "number",
        "key": "yawspeed",
        "value": -0.4000000059604645
      },
      {
        "kind": "number",
        "key": "repr_offset_q_0",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "repr_offset_q_1",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "repr_offset_q_2",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "repr_offset_q_3",
        "value": 0.0
      }
    ],
    "meta": {
      "messageId": 31,
      "systemId": 2,
      "componentId": 1,
      "packetSequence": 1
    }
  },
  {
    "sessionId": "tuning",
    "messageKey": "ATTITUDE_TARGET/2/1",
    "messageName": "ATTITUDE_TARGET",
    "timestampMs": 100002,
    "fields": [
      {
        "kind": "string",
        "key": "type",
        "value": "ATTITUDE_TARGET"
      },
      {
        "kind": "number",
        "key": "time_boot_ms",
        "value": 1002.0
      },
      {
        "kind": "number",
        "key": "q_0",
        "value": 1.0
      },
      {
        "kind": "number",
        "key": "q_1",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "q_2",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "q_3",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "body_roll_rate",
        "value": 0.10000000149011612
      },
      {
        "kind": "number",
        "key": "body_pitch_rate",
        "value": 0.20000000298023224
      },
      {
        "kind": "number",
        "key": "body_yaw_rate",
        "value": 0.30000001192092896
      },
      {
        "kind": "number",
        "key": "thrust",
        "value": 0.5
      },
      {
        "kind": "string",
        "key": "type_mask",
        "value": ""
      }
    ],
    "meta": {
      "messageId": 83,
      "systemId": 2,
      "componentId": 1,
      "packetSequence": 2
    }
  },
  {
    "sessionId": "tuning",
    "messageKey": "LOCAL_POSITION_NED/2/1",
    "messageName": "LOCAL_POSITION_NED",
    "timestampMs": 100003,
    "fields": [
      {
        "kind": "string",
        "key": "type",
        "value": "LOCAL_POSITION_NED"
      },
      {
        "kind": "number",
        "key": "time_boot_ms",
        "value": 1003.0
      },
      {
        "kind": "number",
        "key": "x",
        "value": 1.0
      },
      {
        "kind": "number",
        "key": "y",
        "value": 2.0
      },
      {
        "kind": "number",
        "key": "z",
        "value": -3.0
      },
      {
        "kind": "number",
        "key": "vx",
        "value": 0.10000000149011612
      },
      {
        "kind": "number",
        "key": "vy",
        "value": 0.20000000298023224
      },
      {
        "kind": "number",
        "key": "vz",
        "value": -0.30000001192092896
      }
    ],
    "meta": {
      "messageId": 32,
      "systemId": 2,
      "componentId": 1,
      "packetSequence": 3
    }
  },
  {
    "sessionId": "tuning",
    "messageKey": "POSITION_TARGET_LOCAL_NED/2/1",
    "messageName": "POSITION_TARGET_LOCAL_NED",
    "timestampMs": 100004,
    "fields": [
      {
        "kind": "string",
        "key": "type",
        "value": "POSITION_TARGET_LOCAL_NED"
      },
      {
        "kind": "number",
        "key": "time_boot_ms",
        "value": 1004.0
      },
      {
        "kind": "number",
        "key": "x",
        "value": 1.5
      },
      {
        "kind": "number",
        "key": "y",
        "value": 2.5
      },
      {
        "kind": "number",
        "key": "z",
        "value": -3.5
      },
      {
        "kind": "number",
        "key": "vx",
        "value": 0.20000000298023224
      },
      {
        "kind": "number",
        "key": "vy",
        "value": 0.30000001192092896
      },
      {
        "kind": "number",
        "key": "vz",
        "value": -0.4000000059604645
      },
      {
        "kind": "number",
        "key": "afx",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "afy",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "afz",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "yaw",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "yaw_rate",
        "value": 0.0
      },
      {
        "kind": "string",
        "key": "type_mask",
        "value": "POSITION_TARGET_TYPEMASK_Y_IGNORE | POSITION_TARGET_TYPEMASK_VZ_IGNORE"
      },
      {
        "kind": "string",
        "key": "coordinate_frame",
        "value": "MAV_FRAME_LOCAL_NED"
      }
    ],
    "meta": {
      "messageId": 85,
      "systemId": 2,
      "componentId": 1,
      "packetSequence": 4
    }
  },
  {
    "sessionId": "tuning",
    "messageKey": "ATTITUDE_TARGET/2/1",
    "messageName": "ATTITUDE_TARGET",
    "timestampMs": 100005,
    "fields": [
      {
        "kind": "string",
        "key": "type",
        "value": "ATTITUDE_TARGET"
      },
      {
        "kind": "number",
        "key": "time_boot_ms",
        "value": 1005.0
      },
      {
        "kind": "number",
        "key": "q_0",
        "value": 1.0
      },
      {
        "kind": "number",
        "key": "q_1",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "q_2",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "q_3",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "body_roll_rate",
        "value": 0.20000000298023224
      },
      {
        "kind": "number",
        "key": "body_pitch_rate",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "body_yaw_rate",
        "value": 0.0
      },
      {
        "kind": "number",
        "key": "thrust",
        "value": 0.0
      },
      {
        "kind": "string",
        "key": "type_mask",
        "value": "ATTITUDE_TARGET_TYPEMASK_BODY_PITCH_RATE_IGNORE | ATTITUDE_TARGET_TYPEMASK_ATTITUDE_IGNORE"
      }
    ],
    "meta": {
      "messageId": 83,
      "systemId": 2,
      "componentId": 1,
      "packetSequence": 5
    }
  }
] satisfies DecodedMessage[];
