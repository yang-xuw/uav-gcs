use super::*;

impl HammerClient {
    pub(super) fn read_response(
        &mut self,
        response: &Response,
        result: u8,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let job = self.download.as_mut().ok_or("No parameter download")?;
        if result == 1 && job.index == 0 && response.param_count == 0 {
            self.pending = None;
            self.download = None;
            self.count = 0;
            self.status("ready", None, None, None, output);
            return Ok(());
        }
        let field = FIELDS[job.field];
        if result != 0
            && !(result == 10 && field != 1 && field != 0)
            && !(result == 7 && matches!(field, 0 | 4 | 5 | 6))
        {
            return Err(format!(
                "Parameter {} field {field}: {}",
                job.index,
                result_message(result)
            ));
        }
        if result == 0 {
            if self.count != 0 && self.count != response.param_count {
                return Err("Parameter directory changed; refresh it again".into());
            }
            self.count = response.param_count;
        }
        if self.count == 0 || job.index >= self.count {
            return Err("Parameter directory changed; refresh it again".into());
        }
        if field == 1 && job.current.is_none() {
            let kind = response.mavtype as u8;
            if values::width(kind).map(|width| width * response.element_count as usize)
                != Some(response.value_size as usize)
                || response.element_count == 0
            {
                return Err("Invalid parameter type, element count or value size".into());
            }
            job.current = Some(MavlinkParameterValueEvent {
                parameter_id: Some(response.parameter),
                protocol: Some("hammer".into()),
                element_count: Some(response.element_count),
                value_size: Some(response.value_size),
                param_type: format!("HAMMER_PARAM_TYPE_{kind}"),
                param_index: job.index,
                param_count: self.count,
                timestamp_ms: now_millis(),
                system_id: self.target.0,
                component_id: self.target.1,
                metadata: Some(json!({})),
                ..Default::default()
            });
        }
        let record = job
            .current
            .as_mut()
            .ok_or("Missing parameter directory entry")?;
        let stable_id = record.parameter_id.unwrap();
        if result == 0
            && (record.parameter_id != Some(response.parameter)
                || record.value_size != Some(response.value_size)
                || record.element_count != Some(response.element_count)
                || record.param_type != format!("HAMMER_PARAM_TYPE_{}", response.mavtype as u8))
        {
            return Err("Parameter metadata changed during the download".into());
        }
        if result == 0 {
            let length = response.length as usize;
            if length > 224
                || response.offset as usize != job.bytes.len()
                || response.total_size as usize > MAX_TEXT_BYTES
                || response.offset.saturating_add(response.length as u32) > response.total_size
                || job
                    .total_size
                    .is_some_and(|total| total != response.total_size)
            {
                return Err("Invalid parameter field page".into());
            }
            job.total_size = Some(response.total_size);
            job.bytes.extend_from_slice(&response.data[..length]);
            if job.bytes.len() < response.total_size as usize {
                if length == 0 || !matches!(field, 1 | 2 | 3) {
                    return Err("Incomplete parameter value or empty text page".into());
                }
                let operation = if field == 1 { 0 } else { 1 };
                let parameter = if operation == 0 {
                    job.index
                } else {
                    response.parameter
                };
                let offset = job.bytes.len() as u32;
                self.send(operation, field, parameter, offset, &[], 0, output);
                return Ok(());
            }
            match field {
                1 | 2 | 3 => {
                    let text = String::from_utf8(job.bytes.clone())
                        .map_err(|_| "Parameter text is not UTF-8")?;
                    if field == 1 {
                        if text.is_empty() {
                            return Err("Empty parameter name".into());
                        }
                        record.name = text;
                    } else {
                        record.metadata.as_mut().unwrap()
                            [if field == 2 { "unit" } else { "description" }] = json!(text);
                    }
                }
                7 => {
                    if job.bytes.len() != 8 {
                        return Err("NORM_LIMITS must contain two float32 values".into());
                    }
                    let low = f32::from_le_bytes(job.bytes[..4].try_into().unwrap());
                    let high = f32::from_le_bytes(job.bytes[4..].try_into().unwrap());
                    if !low.is_finite() || !high.is_finite() || low < 0.0 || low > high {
                        return Err("Invalid norm limits".into());
                    }
                    record.metadata.as_mut().unwrap()["normLimits"] = json!([low, high]);
                }
                _ => {
                    let value = values::decode(
                        response.mavtype as u8,
                        response.element_count,
                        response.value_size,
                        &job.bytes,
                    )?;
                    if field == 0 {
                        record.value = value;
                    } else {
                        record.metadata.as_mut().unwrap()[match field {
                            4 => "defaultValue",
                            5 => "min",
                            6 => "max",
                            _ => unreachable!(),
                        }] = value;
                    }
                }
            }
        } else if result == 7 && field == 0 {
            record.read_error = Some("Value exceeds the protocol's 224-byte limit".into());
        }
        record.timestamp_ms = now_millis();
        if field == 1 || field == 0 {
            output
                .protocol_events
                .push(ProtocolEvent::MavlinkParameter(record.clone()));
        }
        job.bytes.clear();
        job.total_size = None;
        job.field += 1;
        if job.field == FIELDS.len() {
            let record = job.current.take().unwrap();
            if self.records.contains_key(&stable_id) {
                return Err("Duplicate stable parameter ID in the directory".into());
            }
            output
                .protocol_events
                .push(ProtocolEvent::MavlinkParameter(record.clone()));
            self.records.insert(stable_id, record);
            job.index += 1;
            job.field = 0;
        }
        if job.index >= self.count {
            self.pending = None;
            self.download = None;
            self.status("ready", None, None, None, output);
        } else {
            let index = job.index;
            let field = FIELDS[job.field];
            let operation = if field == 1 { 0 } else { 1 };
            self.status("loading", None, None, None, output);
            self.send(
                operation,
                field,
                if operation == 0 { index } else { stable_id },
                0,
                &[],
                0,
                output,
            );
        }
        Ok(())
    }
}
