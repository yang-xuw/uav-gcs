use super::*;
use mavlink::dialects::ardupilotmega as common;

#[test]
fn target_validity_is_numeric_in_cache_without_replacing_message_enum_labels() {
    let mut adapter = MavlinkAdapter::new();
    for (frame, mask) in [
        (common::MavFrame::MAV_FRAME_LOCAL_NED, 0),
        (common::MavFrame::MAV_FRAME_LOCAL_OFFSET_NED, 7),
    ] {
        let message =
            MavMessage::POSITION_TARGET_LOCAL_NED(common::POSITION_TARGET_LOCAL_NED_DATA {
                time_boot_ms: 42,
                x: f32::NAN,
                y: 2.0,
                z: -3.0,
                coordinate_frame: frame,
                type_mask: common::PositionTargetTypemask::from_bits_truncate(mask),
                ..Default::default()
            });
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: 2,
                component_id: 1,
                sequence: 1,
            },
            &message,
        );
        let output = adapter.on_rx(raw.as_slice(), 0);
        for (name, value) in [
            ("coordinate_frame", frame as u8 as f64),
            ("type_mask", mask as f64),
        ] {
            let samples: Vec<_> = output
                .channel_samples
                .samples()
                .into_iter()
                .filter(|sample| {
                    sample.channel_key == format!("mavlink.POSITION_TARGET_LOCAL_NED.{name}")
                })
                .collect();
            assert_eq!(samples.len(), 1);
            assert_eq!(samples[0].value, value);
        }
        assert!(output
            .channel_samples
            .samples()
            .iter()
            .all(|sample| sample.value.is_finite()));
        assert!(output.decoded_messages[0].fields.iter().any(
            |field| matches!(field, DecodedField::String { key, .. } if key == "coordinate_frame")
        ));
    }
}
