use std::io;
use std::mem::{size_of, size_of_val};
use std::ptr::{null, null_mut};
use windows_sys::core::GUID;
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_DevNode_PropertyW, CM_Get_Device_IDW, CM_Get_Parent, SetupDiDestroyDeviceInfoList,
    SetupDiEnumDeviceInfo, SetupDiGetClassDevsW, SetupDiOpenDevRegKey, CM_DEVCAP_UNIQUEID,
    CR_SUCCESS, DICS_FLAG_GLOBAL, DIGCF_PRESENT, DIREG_DEV, GUID_DEVCLASS_MODEM,
    GUID_DEVCLASS_PORTS, HDEVINFO, MAX_DEVICE_ID_LEN, SP_DEVINFO_DATA,
};
use windows_sys::Win32::Devices::Properties::{
    DEVPKEY_Device_Capabilities, DEVPKEY_Device_LocationPaths, DEVPROP_TYPE_STRING_LIST,
    DEVPROP_TYPE_UINT32,
};
use windows_sys::Win32::Foundation::{ERROR_NO_MORE_ITEMS, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Registry::{RegCloseKey, RegQueryValueExW, KEY_READ, REG_SZ};

use super::tracking::UsbPort;
use super::Result;

struct DeviceSet(HDEVINFO);

impl Drop for DeviceSet {
    fn drop(&mut self) {
        // SAFETY: the set is owned by this wrapper and has not been destroyed.
        unsafe { SetupDiDestroyDeviceInfoList(self.0) };
    }
}

pub(super) fn usb_ports() -> Result<Vec<UsbPort>> {
    let mut ports = Vec::new();
    for class in [&GUID_DEVCLASS_PORTS, &GUID_DEVCLASS_MODEM] {
        append_usb_ports(class, &mut ports)?;
    }
    Ok(ports)
}

fn append_usb_ports(class: &GUID, ports: &mut Vec<UsbPort>) -> Result<()> {
    // SAFETY: the class GUID is valid and the other pointers are optional.
    let handle = unsafe { SetupDiGetClassDevsW(class, null(), 0, DIGCF_PRESENT) };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error().into());
    }
    let devices = DeviceSet(handle);
    for index in 0.. {
        let mut device = SP_DEVINFO_DATA {
            cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
            ClassGuid: *class,
            DevInst: 0,
            Reserved: 0,
        };
        // SAFETY: the handle and writable device structure are valid.
        if unsafe { SetupDiEnumDeviceInfo(devices.0, index, &mut device) } == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_NO_MORE_ITEMS as i32) {
                break;
            }
            return Err(error.into());
        }
        if let Some(port) = read_usb_port(&devices, &device) {
            if !ports.contains(&port) {
                ports.push(port);
            }
        }
    }
    Ok(())
}

fn read_usb_port(devices: &DeviceSet, info: &SP_DEVINFO_DATA) -> Option<UsbPort> {
    let port = port_name(devices, info)?;
    let mut node = info.DevInst;
    let mut id = device_id(node)?;
    let (vid, pid, composite, _) = usb_instance(&id)?;
    if composite {
        let mut parent = 0;
        // SAFETY: the output is valid and node was obtained from SetupAPI.
        if unsafe { CM_Get_Parent(&mut parent, node, 0) } != CR_SUCCESS {
            return None;
        }
        node = parent;
        id = device_id(node)?;
    }
    let (parent_vid, parent_pid, interface, instance) = usb_instance(&id)?;
    if (vid, pid) != (parent_vid, parent_pid) || interface {
        return None;
    }
    // A generated Windows instance ID is not a device serial number.
    let serial = unique_id(node).then(|| instance.to_owned());
    Some(UsbPort {
        port,
        vid,
        pid,
        serial,
        locations: usb_locations(node),
    })
}

fn port_name(devices: &DeviceSet, info: &SP_DEVINFO_DATA) -> Option<String> {
    // SAFETY: info came from this device set.
    let key =
        unsafe { SetupDiOpenDevRegKey(devices.0, info, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_READ) };
    if key == INVALID_HANDLE_VALUE {
        return None;
    }
    let property: Vec<_> = "PortName".encode_utf16().chain([0]).collect();
    let mut buffer = [0u16; 32];
    let mut size = size_of_val(&buffer) as u32;
    let mut kind = 0;
    // SAFETY: the key is open and size describes the writable buffer in bytes.
    let result = unsafe {
        let result = RegQueryValueExW(
            key,
            property.as_ptr(),
            null_mut(),
            &mut kind,
            buffer.as_mut_ptr().cast(),
            &mut size,
        );
        RegCloseKey(key);
        result
    };
    let name = (result == 0 && kind == REG_SZ)
        .then(|| decode(&buffer))
        .flatten()?
        .to_ascii_uppercase();
    let suffix = name.strip_prefix("COM")?;
    (!suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())).then_some(name)
}

fn device_id(node: u32) -> Option<String> {
    let mut id = [0u16; MAX_DEVICE_ID_LEN as usize];
    // SAFETY: the length is in UTF-16 characters and the buffer holds that many.
    let result = unsafe { CM_Get_Device_IDW(node, id.as_mut_ptr(), id.len() as u32, 0) };
    (result == CR_SUCCESS)
        .then(|| decode(&id))
        .flatten()
        .map(|id| id.to_ascii_uppercase())
}

fn decode(units: &[u16]) -> Option<String> {
    let value = units.split(|unit| *unit == 0).next()?;
    (!value.is_empty())
        .then(|| String::from_utf16(value).ok())
        .flatten()
}

fn usb_instance(id: &str) -> Option<(u16, u16, bool, &str)> {
    let mut fields = id.split('\\');
    if fields.next()? != "USB" {
        return None;
    }
    let hardware = fields.next()?;
    let instance = fields.next().filter(|value| !value.is_empty())?;
    let mut parts = hardware.split('&');
    let vid = u16::from_str_radix(parts.next()?.strip_prefix("VID_")?, 16).ok()?;
    let pid = u16::from_str_radix(parts.next()?.strip_prefix("PID_")?, 16).ok()?;
    Some((
        vid,
        pid,
        parts.any(|part| part.starts_with("MI_")),
        instance,
    ))
}

fn unique_id(node: u32) -> bool {
    let mut value = 0u32;
    let mut size = size_of_val(&value) as u32;
    let mut kind = 0;
    // SAFETY: the property key is static and the output buffer has the given size.
    let result = unsafe {
        CM_Get_DevNode_PropertyW(
            node,
            &DEVPKEY_Device_Capabilities,
            &mut kind,
            (&mut value as *mut u32).cast(),
            &mut size,
            0,
        )
    };
    result == CR_SUCCESS && kind == DEVPROP_TYPE_UINT32 && value & CM_DEVCAP_UNIQUEID != 0
}

fn usb_locations(node: u32) -> Vec<String> {
    let mut buffer = [0u16; 1024];
    let mut size = size_of_val(&buffer) as u32;
    let mut kind = 0;
    // SAFETY: the property key is static and size describes the UTF-16 output buffer in bytes.
    let result = unsafe {
        CM_Get_DevNode_PropertyW(
            node,
            &DEVPKEY_Device_LocationPaths,
            &mut kind,
            buffer.as_mut_ptr().cast(),
            &mut size,
            0,
        )
    };
    if result != CR_SUCCESS
        || kind != DEVPROP_TYPE_STRING_LIST
        || size as usize > size_of_val(&buffer)
    {
        return Vec::new();
    }
    let mut locations: Vec<_> = buffer[..size as usize / 2]
        .split(|unit| *unit == 0)
        .filter_map(decode)
        .map(|path| path.to_ascii_uppercase())
        .filter(|path| {
            path.rsplit('#')
                .next()
                .is_some_and(|part| part.starts_with("USB(") && part.ends_with(')'))
        })
        .collect();
    locations.sort_unstable();
    locations
}
