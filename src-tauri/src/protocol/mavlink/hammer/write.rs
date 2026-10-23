use super::*;

impl HammerClient {
    pub(in crate::protocol::mavlink) fn begin_write(
        &mut self,
        payload: &Value,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        if self.busy() {
            return Err("Finish the current parameter request before writing".into());
        }
        let id = payload
            .get("parameterId")
            .and_then(Value::as_u64)
            .and_then(|id| u16::try_from(id).ok())
            .ok_or("Missing stable parameter ID")?;
        let record = self
            .records
            .get(&id)
            .ok_or("Refresh the parameter list before editing")?;
        let target = (
            super::parameters::payload_u8(payload, "systemId")?.unwrap_or(0),
            super::parameters::payload_u8(payload, "componentId")?.unwrap_or(0),
        );
        if target != self.target || target.0 == 0 || target.1 == 0 {
            return Err("SET requires the exact nonzero device address".into());
        }
        let kind = record
            .param_type
            .trim_start_matches("HAMMER_PARAM_TYPE_")
            .parse::<u8>()
            .map_err(|_| "Invalid parameter type")?;
        let bytes = values::encode(
            kind,
            record.element_count.unwrap(),
            record.value_size.unwrap(),
            payload.get("value").ok_or("Missing parameter value")?,
        )?;
        let ui_id = payload
            .get("requestId")
            .and_then(Value::as_str)
            .ok_or("Missing parameter write transaction ID")?
            .to_string();
        self.status("writing", None, Some(ui_id.clone()), Some(id), output);
        self.write = Some(Write {
            parameter: id,
            ui_id,
            bytes: bytes.clone(),
        });
        self.send(2, 0, id, 0, &bytes, kind, output);
        Ok(())
    }
    pub(super) fn write_response(
        &mut self,
        response: &Response,
        result: u8,
        output: &mut ProtocolOutput,
    ) {
        if !matches!(result, 0 | 6) {
            self.fail(
                format!("SET rejected: {}", result_message(result)),
                false,
                output,
            );
            return;
        }
        let write = self.write.take().unwrap();
        if response.length as usize != write.bytes.len()
            || response.total_size as usize != write.bytes.len()
            || response.data[..response.length as usize] != write.bytes
        {
            self.write = Some(write);
            self.fail(
                "SET reply did not echo the submitted value; read it again to verify".into(),
                true,
                output,
            );
            return;
        }
        let record = self.records.get_mut(&write.parameter).unwrap();
        let kind = record
            .param_type
            .trim_start_matches("HAMMER_PARAM_TYPE_")
            .parse::<u8>()
            .unwrap_or(0);
        if result == 0
            && (response.mavtype as u8 != kind
                || response.value_size != record.value_size.unwrap_or(0)
                || response.element_count != record.element_count.unwrap_or(0))
        {
            self.write = Some(write);
            self.fail("SET reply changed the parameter shape".into(), true, output);
            return;
        }
        match values::decode(
            kind,
            record.element_count.unwrap(),
            record.value_size.unwrap(),
            &write.bytes,
        ) {
            Ok(value) => {
                record.value = value;
                record.timestamp_ms = now_millis();
                output
                    .protocol_events
                    .push(ProtocolEvent::MavlinkParameter(record.clone()));
            }
            Err(message) => {
                self.write = Some(write);
                self.fail(message, true, output);
                return;
            }
        }
        self.pending = None;
        self.status(if result == 0 { "saved" } else { "storage-error" }, if result == 6 { Some("RAM was updated, but FRAM save failed. The value is not confirmed persistent. Retry saving with a new transaction.".into()) } else { None }, Some(write.ui_id), Some(write.parameter), output);
    }
}
