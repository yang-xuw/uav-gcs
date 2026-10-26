#!/usr/bin/env python3
"""Generate independent MAVLink 2 actuator-test vectors; optionally check the C codec.

Requires pymavlink (and a C compiler for --check-c). Normal cargo tests use the
checked-in JSON and do not require Python. No generated codec is kept in the repo.
"""

import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile

from pymavlink.generator import mavgen


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "test/rust/protocol/mavlink/hammer/actuator_test_vectors.json"


def sparse(entries, zero=0.0):
    values = [zero] * 16
    for index, value in entries.items():
        values[index] = value
    return values


def cases():
    target = dict(motor_value=sparse({0: 0.125, 15: 0.25}),
                  servo_angle=sparse({2: 0.5, 15: -0.5}),
                  motor_mask=0x8001, servo_mask=0x8004, timeout_ms=500,
                  target_system=42, target_component=7)
    stop = dict(target, motor_value=sparse({}), servo_angle=sparse({}),
                motor_mask=0, servo_mask=0, timeout_ms=0)
    ack = dict(target_system=255, target_component=190, result=0)
    return [
        ("targets", "HAMMER_ACTUATOR_TEST", target, 255, 190),
        ("stop", "HAMMER_ACTUATOR_TEST", stop, 255, 190),
        ("accepted", "HAMMER_ACTUATOR_TEST_ACK", ack, 42, 7),
        ("invalid_argument", "HAMMER_ACTUATOR_TEST_ACK", dict(ack, result=1), 42, 7),
        ("denied", "HAMMER_ACTUATOR_TEST_ACK", dict(ack, result=2), 42, 7),
    ]


def c_literal(value, field_type):
    if field_type == "float":
        number = format(float(value), ".9g")
        if "." not in number and "e" not in number:
            number += ".0"
        return number + "f"
    return f"UINT64_C({value})" if field_type == "uint64_t" else str(value)


def check_c_codec(directory, xml, vectors, module):
    output = directory / "c"
    if not mavgen.mavgen(mavgen.Opts(str(output), wire_protocol="2.0", language="C"), [str(xml)]):
        raise RuntimeError("C MAVLink generation failed")
    lines = ['#include <stdio.h>', '#include "hammer/mavlink.h"', 'int main(void) {']
    for vector in vectors:
        name = vector["message"].lower()
        message_type = getattr(module, f"MAVLink_{name}_message")
        types = dict(zip(message_type.fieldnames, message_type.fieldtypes))
        lines += ["{", f"mavlink_{name}_t value = {{0}};"]
        for field, value in vector["fields"].items():
            if isinstance(value, list):
                lines += [f"value.{field}[{i}] = {c_literal(item, types[field])};"
                          for i, item in enumerate(value)]
            else:
                lines += [f"value.{field} = {c_literal(value, types[field])};"]
        header = vector["header"]
        lines += ["mavlink_message_t message;", "uint8_t bytes[MAVLINK_MAX_PACKET_LEN];",
                  f"mavlink_get_channel_status(MAVLINK_COMM_0)->current_tx_seq = {header['sequence']};",
                  f"mavlink_msg_{name}_encode({header['system_id']}, {header['component_id']}, &message, &value);",
                  "uint16_t count = mavlink_msg_to_send_buffer(bytes, &message);",
                  'for (uint16_t i = 0; i < count; ++i) printf("%02x", bytes[i]);',
                  'printf("\\n");', "}"]
    lines += ["return 0;", "}"]
    source = directory / "check.c"
    source.write_text("\n".join(lines), encoding="utf-8")
    binary = directory / "check-c"
    subprocess.run(["cc", "-std=c11", "-Wno-address-of-packed-member", "-I", str(output),
                    str(source), "-o", str(binary)], check=True)
    actual = subprocess.check_output([str(binary)], text=True).splitlines()
    if actual != [vector["frame_hex"] for vector in vectors]:
        raise RuntimeError("C and Python produced different MAVLink frames")
    print(f"C/Python compatibility: {len(vectors)} vectors passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the existing fixture without writing")
    parser.add_argument("--check-c", action="store_true", help="Also generate and compile the C dialect")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="hammer-actuator-test-") as temporary:
        directory = Path(temporary)
        xml = directory / "hammer.xml"
        # Match build.rs: the product messages have no dependencies on common enums.
        xml.write_text((ROOT / "md/param_mavlink/development.xml").read_text(encoding="utf-8")
                       .replace("<include>common.xml</include>", ""), encoding="utf-8")
        destination = directory / "hammer"
        opts = mavgen.Opts(str(destination), wire_protocol="2.0", language="Python3")
        if not mavgen.mavgen(opts, [str(xml)]):
            raise RuntimeError("Python MAVLink generation failed")
        spec = importlib.util.spec_from_file_location("hammer_test_vectors", destination.with_suffix(".py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        vectors = []
        for index, (case, name, fields, system, component) in enumerate(cases()):
            message = getattr(module, f"MAVLink_{name.lower()}_message")(**fields)
            writer = module.MAVLink(None, srcSystem=system, srcComponent=component)
            writer.seq = 30 + index
            frame = message.pack(writer, force_mavlink1=False)
            vectors.append(dict(case=case, message=name, message_id=message.id,
                                crc_extra=message.crc_extra, full_payload_length=message.unpacker.size,
                                header=dict(system_id=system, component_id=component, sequence=writer.seq),
                                fields=fields, frame_hex=frame.hex()))
        if args.check_c:
            check_c_codec(directory, xml, vectors, module)
        content = json.dumps({"generated_by": "tools/generate-actuator-test-vectors.py", "vectors": vectors},
                             ensure_ascii=False, indent=2) + "\n"
        if args.check:
            if OUTPUT.read_text(encoding="utf-8") != content:
                raise SystemExit("Actuator test vectors are stale; rerun this tool without --check")
        else:
            OUTPUT.write_text(content, encoding="utf-8")
        for vector in vectors:
            print(f"{vector['case']}: id={vector['message_id']} max_payload={vector['full_payload_length']} CRC_EXTRA={vector['crc_extra']}")


if __name__ == "__main__":
    main()
