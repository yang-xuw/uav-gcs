// Generated from MAVLink wire decoding. Update with UPDATE_TUNING_TELEMETRY=1 cargo test tuning_telemetry_fixture.
import type { ChannelDescriptor, ChannelSample, DecodedMessage } from '@src/models/session';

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

export const tuningTelemetryChannels = [
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.time_boot_ms",
    "displayName": "ATTITUDE.time_boot_ms",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "time_boot_ms"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.roll",
    "displayName": "ATTITUDE.roll",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "roll"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.pitch",
    "displayName": "ATTITUDE.pitch",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "pitch"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.yaw",
    "displayName": "ATTITUDE.yaw",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "yaw"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.rollspeed",
    "displayName": "ATTITUDE.rollspeed",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "rollspeed"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.pitchspeed",
    "displayName": "ATTITUDE.pitchspeed",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "pitchspeed"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE.yawspeed",
    "displayName": "ATTITUDE.yawspeed",
    "sourceMessageName": "ATTITUDE",
    "sourceFieldKey": "yawspeed"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.time_boot_ms",
    "displayName": "ATTITUDE_QUATERNION.time_boot_ms",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "time_boot_ms"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q1",
    "displayName": "ATTITUDE_QUATERNION.q1",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "q1"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q2",
    "displayName": "ATTITUDE_QUATERNION.q2",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "q2"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q3",
    "displayName": "ATTITUDE_QUATERNION.q3",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "q3"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q4",
    "displayName": "ATTITUDE_QUATERNION.q4",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "q4"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.rollspeed",
    "displayName": "ATTITUDE_QUATERNION.rollspeed",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "rollspeed"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.pitchspeed",
    "displayName": "ATTITUDE_QUATERNION.pitchspeed",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "pitchspeed"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.yawspeed",
    "displayName": "ATTITUDE_QUATERNION.yawspeed",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "yawspeed"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_0",
    "displayName": "ATTITUDE_QUATERNION.repr_offset_q_0",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "repr_offset_q_0"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_1",
    "displayName": "ATTITUDE_QUATERNION.repr_offset_q_1",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "repr_offset_q_1"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_2",
    "displayName": "ATTITUDE_QUATERNION.repr_offset_q_2",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "repr_offset_q_2"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_3",
    "displayName": "ATTITUDE_QUATERNION.repr_offset_q_3",
    "sourceMessageName": "ATTITUDE_QUATERNION",
    "sourceFieldKey": "repr_offset_q_3"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.type_mask",
    "displayName": "ATTITUDE_TARGET.type_mask",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "type_mask"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.time_boot_ms",
    "displayName": "ATTITUDE_TARGET.time_boot_ms",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "time_boot_ms"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.q_0",
    "displayName": "ATTITUDE_TARGET.q_0",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "q_0"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.q_1",
    "displayName": "ATTITUDE_TARGET.q_1",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "q_1"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.q_2",
    "displayName": "ATTITUDE_TARGET.q_2",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "q_2"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.q_3",
    "displayName": "ATTITUDE_TARGET.q_3",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "q_3"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.body_roll_rate",
    "displayName": "ATTITUDE_TARGET.body_roll_rate",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "body_roll_rate"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.body_pitch_rate",
    "displayName": "ATTITUDE_TARGET.body_pitch_rate",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "body_pitch_rate"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.body_yaw_rate",
    "displayName": "ATTITUDE_TARGET.body_yaw_rate",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "body_yaw_rate"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.ATTITUDE_TARGET.thrust",
    "displayName": "ATTITUDE_TARGET.thrust",
    "sourceMessageName": "ATTITUDE_TARGET",
    "sourceFieldKey": "thrust"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.time_boot_ms",
    "displayName": "LOCAL_POSITION_NED.time_boot_ms",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "time_boot_ms"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.x",
    "displayName": "LOCAL_POSITION_NED.x",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "x"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.y",
    "displayName": "LOCAL_POSITION_NED.y",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "y"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.z",
    "displayName": "LOCAL_POSITION_NED.z",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "z"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.vx",
    "displayName": "LOCAL_POSITION_NED.vx",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "vx"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.vy",
    "displayName": "LOCAL_POSITION_NED.vy",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "vy"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.LOCAL_POSITION_NED.vz",
    "displayName": "LOCAL_POSITION_NED.vz",
    "sourceMessageName": "LOCAL_POSITION_NED",
    "sourceFieldKey": "vz"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.type_mask",
    "displayName": "POSITION_TARGET_LOCAL_NED.type_mask",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "type_mask"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.coordinate_frame",
    "displayName": "POSITION_TARGET_LOCAL_NED.coordinate_frame",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "coordinate_frame"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.time_boot_ms",
    "displayName": "POSITION_TARGET_LOCAL_NED.time_boot_ms",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "time_boot_ms"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.x",
    "displayName": "POSITION_TARGET_LOCAL_NED.x",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "x"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.y",
    "displayName": "POSITION_TARGET_LOCAL_NED.y",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "y"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.z",
    "displayName": "POSITION_TARGET_LOCAL_NED.z",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "z"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.vx",
    "displayName": "POSITION_TARGET_LOCAL_NED.vx",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "vx"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.vy",
    "displayName": "POSITION_TARGET_LOCAL_NED.vy",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "vy"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.vz",
    "displayName": "POSITION_TARGET_LOCAL_NED.vz",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "vz"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.afx",
    "displayName": "POSITION_TARGET_LOCAL_NED.afx",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "afx"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.afy",
    "displayName": "POSITION_TARGET_LOCAL_NED.afy",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "afy"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.afz",
    "displayName": "POSITION_TARGET_LOCAL_NED.afz",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "afz"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.yaw",
    "displayName": "POSITION_TARGET_LOCAL_NED.yaw",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "yaw"
  },
  {
    "sessionId": "tuning",
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.yaw_rate",
    "displayName": "POSITION_TARGET_LOCAL_NED.yaw_rate",
    "sourceMessageName": "POSITION_TARGET_LOCAL_NED",
    "sourceFieldKey": "yaw_rate"
  }
] satisfies ChannelDescriptor[];

export const tuningTelemetrySamples = [
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.time_boot_ms",
    "value": 1000.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.roll",
    "value": 0.10000000149011612
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.pitch",
    "value": -0.20000000298023224
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.yaw",
    "value": 3.119999885559082
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.rollspeed",
    "value": 0.30000001192092896
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.pitchspeed",
    "value": -0.4000000059604645
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100000.0,
    "channelKey": "mavlink.ATTITUDE.yawspeed",
    "value": 0.5
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.time_boot_ms",
    "value": 1001.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q1",
    "value": 1.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q2",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q3",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.q4",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.rollspeed",
    "value": 0.20000000298023224
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.pitchspeed",
    "value": 0.30000001192092896
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.yawspeed",
    "value": -0.4000000059604645
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_0",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_1",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_2",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100001.0,
    "channelKey": "mavlink.ATTITUDE_QUATERNION.repr_offset_q_3",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.type_mask",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.time_boot_ms",
    "value": 1002.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_0",
    "value": 1.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_1",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_2",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_3",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.body_roll_rate",
    "value": 0.10000000149011612
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.body_pitch_rate",
    "value": 0.20000000298023224
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.body_yaw_rate",
    "value": 0.30000001192092896
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100002.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.thrust",
    "value": 0.5
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.time_boot_ms",
    "value": 1003.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.x",
    "value": 1.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.y",
    "value": 2.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.z",
    "value": -3.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.vx",
    "value": 0.10000000149011612
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.vy",
    "value": 0.20000000298023224
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100003.0,
    "channelKey": "mavlink.LOCAL_POSITION_NED.vz",
    "value": -0.30000001192092896
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.type_mask",
    "value": 34.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.coordinate_frame",
    "value": 1.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.time_boot_ms",
    "value": 1004.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.x",
    "value": 1.5
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.y",
    "value": 2.5
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.z",
    "value": -3.5
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.vx",
    "value": 0.20000000298023224
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.vy",
    "value": 0.30000001192092896
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.vz",
    "value": -0.4000000059604645
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.afx",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.afy",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.afz",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.yaw",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100004.0,
    "channelKey": "mavlink.POSITION_TARGET_LOCAL_NED.yaw_rate",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.type_mask",
    "value": 130.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.time_boot_ms",
    "value": 1005.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_0",
    "value": 1.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_1",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_2",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.q_3",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.body_roll_rate",
    "value": 0.20000000298023224
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.body_pitch_rate",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.body_yaw_rate",
    "value": 0.0
  },
  {
    "sessionId": "tuning",
    "timestampMs": 100005.0,
    "channelKey": "mavlink.ATTITUDE_TARGET.thrust",
    "value": 0.0
  }
] satisfies ChannelSample[];
