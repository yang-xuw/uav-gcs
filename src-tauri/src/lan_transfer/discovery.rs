use super::{valid_id, TransferService};
use if_addrs::{get_if_addrs, IfAddr};
use mdns_sd::{Receiver, ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::Arc;

const SERVICE_TYPE: &str = "_uavgcs-share._tcp.local.";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Interface {
    pub name: String,
    pub ip: Ipv4Addr,
    #[serde(skip)]
    mask: Ipv4Addr,
}

impl Interface {
    pub fn contains(&self, address: Ipv4Addr) -> bool {
        let mask = u32::from(self.mask);
        u32::from(self.ip) & mask == u32::from(address) & mask
    }
}

pub(super) fn interfaces() -> Vec<Interface> {
    let Ok(interfaces) = get_if_addrs() else {
        return Vec::new();
    };
    let mut ipv4 = interfaces
        .into_iter()
        .filter_map(|interface| {
            let IfAddr::V4(address) = interface.addr else {
                return None;
            };
            if address.ip.is_loopback()
                || !valid_address(address.ip)
                || address.netmask.is_unspecified()
            {
                return None;
            }
            Some(Interface {
                name: interface.name,
                ip: address.ip,
                mask: address.netmask,
            })
        })
        .collect::<Vec<_>>();
    ipv4.sort_by(|left, right| (left.ip, &left.name).cmp(&(right.ip, &right.name)));
    ipv4.dedup_by_key(|interface| interface.ip);
    ipv4
}

pub(super) fn valid_address(ip: Ipv4Addr) -> bool {
    !(ip.is_unspecified() || ip.is_multicast() || ip.is_broadcast())
}

#[derive(Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Device {
    pub id: String,
    pub name: String,
    pub addresses: Vec<SocketAddrV4>,
    /// The device accepts conversation messages and identifies itself in transfer offers.
    pub chat: bool,
}

pub(super) struct Discovery {
    daemon: ServiceDaemon,
    advertised: Option<(String, u16, Vec<Ipv4Addr>)>,
}

impl Discovery {
    pub fn browse(service: &Arc<TransferService>) -> Result<Self, String> {
        let daemon = ServiceDaemon::new().map_err(|error| error.to_string())?;
        let events = daemon
            .browse(SERVICE_TYPE)
            .map_err(|error| error.to_string())?;
        tokio::spawn(watch(service.clone(), events));
        Ok(Self {
            daemon,
            advertised: None,
        })
    }

    pub fn advertise(
        &mut self,
        id: &str,
        name: &str,
        binding: Option<(u16, Vec<Ipv4Addr>)>,
    ) -> Result<(), String> {
        let Some((port, addresses)) = binding else {
            if let Some((fullname, _, _)) = &self.advertised {
                self.daemon
                    .unregister(fullname)
                    .map_err(|error| error.to_string())?;
                self.advertised = None;
            }
            return Ok(());
        };
        if self
            .advertised
            .as_ref()
            .is_some_and(|(_, old_port, old_ips)| *old_port == port && *old_ips == addresses)
        {
            return Ok(());
        }
        let ips = addresses
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let instance = format!("UAV GCS {}", &id[..12]);
        let host = format!("uav-gcs-{}.local.", &id[..12]);
        let properties = [("id", id), ("name", name), ("chat", "1")];
        let info = ServiceInfo::new(
            SERVICE_TYPE,
            &instance,
            &host,
            ips.as_str(),
            port,
            &properties[..],
        )
        .map_err(|error| error.to_string())?;
        let fullname = info.get_fullname().to_owned();
        self.daemon
            .register(info)
            .map_err(|error| error.to_string())?;
        self.advertised = Some((fullname, port, addresses));
        Ok(())
    }
}

impl Drop for Discovery {
    fn drop(&mut self) {
        let _ = self.daemon.shutdown();
    }
}

async fn watch(service: Arc<TransferService>, events: Receiver<ServiceEvent>) {
    loop {
        let event = tokio::select! {
            _ = service.closed.cancelled() => return,
            result = events.recv_async() => match result { Ok(event) => event, Err(_) => return },
        };
        match event {
            ServiceEvent::ServiceResolved(info) => {
                let Some(id) = info
                    .get_property_val_str("id")
                    .filter(|id| valid_id(id) && *id != service.id)
                else {
                    continue;
                };
                let Some(name) = info
                    .get_property_val_str("name")
                    .filter(|name| super::valid_device_name(name))
                else {
                    continue;
                };
                if info.get_port() == 0 {
                    continue;
                }
                let mut addresses = info
                    .get_addresses_v4()
                    .into_iter()
                    .filter(|ip| valid_address(*ip))
                    .map(|ip| SocketAddrV4::new(ip, info.get_port()))
                    .collect::<Vec<_>>();
                addresses.sort_unstable();
                if addresses.is_empty() {
                    continue;
                }
                service.update_device(
                    info.get_fullname().to_owned(),
                    Some(Device {
                        id: id.to_owned(),
                        name: name.to_owned(),
                        addresses,
                        chat: info.get_property_val_str("chat") == Some("1"),
                    }),
                );
            }
            ServiceEvent::ServiceRemoved(_, fullname) => service.update_device(fullname, None),
            _ => {}
        }
    }
}
