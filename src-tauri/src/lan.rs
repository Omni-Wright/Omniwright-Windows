//! App-wide, user-initiated LAN links. Only approved, bounded data crosses a link.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddrV4},
    sync::Mutex,
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, &'static str>;
const CLOSED: &str = "Peer disconnected. Create a new invitation to reconnect.";
const INVALID: &str = "Invalid or incompatible room invitation.";
const PROTOCOL: &str = "Noise_NNpsk0_25519_ChaChaPoly_SHA256";
const LIMIT: usize = 16_384;
const PAIRING: Duration = Duration::from_secs(120);

#[derive(Default)]
pub struct Hub(Mutex<HashMap<String, (mpsc::Sender<Action>, CancellationToken)>>);
impl Hub {
    pub fn close(&self) {
        if let Ok(mut links) = self.0.lock() {
            for (_, (_, stop)) in links.drain() {
                stop.cancel();
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Start {
    Invite { ip: Ipv4Addr },
    Join { invitation: String },
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Approve,
    Close,
    Send { message: Message },
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Message {
    Offer {
        id: Uuid,
        name: String,
        kind: String,
        bytes: usize,
        sha256: String,
    },
    Accept {
        id: Uuid,
    },
    Data {
        id: Uuid,
        index: usize,
        data: String,
    },
    Complete {
        id: Uuid,
    },
    Cancel {
        id: Uuid,
    },
    Chat {
        id: Uuid,
        text: String,
        direct: bool,
        via: Option<String>,
    },
    Review {
        id: Uuid,
        reply: Option<Uuid>,
        label: String,
        text: String,
    },
    Roster {
        names: Vec<String>,
    },
    Receipt {
        id: Uuid,
    },
}
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Invite { invitation: String },
    Verify { name: String, code: String },
    Connected,
    Received { message: Message },
    Closed { reason: String },
}

fn valid_name(name: &str) -> bool {
    !matches!(
        name.to_ascii_lowercase().as_str(),
        "you" | "room" | "everyone"
    ) && !name.is_empty()
        && name.trim() == name
        && name.chars().count() <= 32
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
}
fn validate(message: &Message, from_host: bool) -> Result<()> {
    match message {
        Message::Offer {
            id,
            name,
            kind,
            bytes,
            sha256,
        } => {
            if id.is_nil()
                || !super::lan_shares::valid_name(name)
                || !matches!(kind.as_str(), "file" | "chat" | "design")
                || !(1..=super::lan_shares::MAX_BYTES).contains(bytes)
                || sha256.len() != 64
                || !sha256.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("Invalid shared item metadata or size.");
            }
        }
        Message::Data { id, index, data } => {
            if id.is_nil()
                || *index > 3000
                || data.is_empty()
                || data.len() > 8192
                || !data
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"+/=".contains(&byte))
            {
                return Err("Invalid shared item chunk.");
            }
        }
        Message::Accept { id } | Message::Complete { id } | Message::Cancel { id }
            if id.is_nil() =>
        {
            return Err(INVALID)
        }
        Message::Accept { .. } | Message::Complete { .. } | Message::Cancel { .. } => {}
        Message::Chat {
            id,
            text,
            direct,
            via,
        } => {
            if id.is_nil()
                || text.trim().is_empty()
                || text.len() > 4096
                || text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
                || via
                    .as_ref()
                    .is_some_and(|name| !from_host || *direct || !valid_name(name))
            {
                return Err("Messages require plain text up to 4096 UTF-8 bytes.");
            }
        }
        Message::Review {
            id,
            reply,
            label,
            text,
        } => {
            if id.is_nil()
                || reply.is_some_and(|parent| parent.is_nil() || parent == *id)
                || label.trim().is_empty()
                || label.len() > 320
                || label.chars().any(char::is_control)
                || text.trim().is_empty()
                || text.len() > 4096
                || text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            {
                return Err("Choose a short source label and up to 4096 UTF-8 bytes.");
            }
        }
        Message::Roster { names } => {
            if !from_host
                || !(2..=10).contains(&names.len())
                || names.iter().any(|n| !valid_name(n))
            {
                return Err(INVALID);
            }
        }
        Message::Receipt { id } if id.is_nil() => return Err(INVALID),
        Message::Receipt { .. } => {}
    }
    Ok(())
}

fn interfaces() -> Result<Vec<(Ipv4Addr, Ipv4Addr)>> {
    let mut addrs: Vec<_> = if_addrs::get_if_addrs()
        .map_err(|_| "Cannot list network interfaces.")?
        .into_iter()
        .filter_map(|interface| match interface.addr {
            if_addrs::IfAddr::V4(v) if v.ip.is_private() && v.prefixlen > 0 => {
                Some((v.ip, v.netmask))
            }
            _ => None,
        })
        .collect();
    // Allow two isolated test profiles on the same workstation in debug builds.
    if cfg!(any(test, debug_assertions)) {
        addrs.push((Ipv4Addr::LOCALHOST, Ipv4Addr::BROADCAST));
    }
    addrs.sort_unstable();
    addrs.dedup();
    Ok(addrs)
}
#[tauri::command]
pub fn lan_interfaces() -> Result<Vec<Ipv4Addr>> {
    Ok(interfaces()?.into_iter().map(|(ip, _)| ip).collect())
}

fn same_lan(ip: Ipv4Addr, mask: Ipv4Addr, other: Ipv4Addr) -> bool {
    (other.is_private() || (cfg!(any(test, debug_assertions)) && other == Ipv4Addr::LOCALHOST))
        && u32::from(mask) != 0
        && (u32::from(ip) & u32::from(mask)) == (u32::from(other) & u32::from(mask))
}
fn invitation(input: &str) -> Result<(SocketAddrV4, Zeroizing<[u8; 32]>)> {
    let (addr, secret) = input
        .trim()
        .strip_prefix("ow1/")
        .and_then(|s| s.split_once('/'))
        .ok_or(INVALID)?;
    if addr.len() > 21 || secret.len() != 43 {
        return Err(INVALID);
    }
    let address: SocketAddrV4 = addr.parse().map_err(|_| INVALID)?;
    if address.port() < 1024
        || !interfaces()?
            .iter()
            .any(|&(ip, mask)| same_lan(ip, mask, *address.ip()))
    {
        return Err("Use an invitation from a computer on your local subnet.");
    }
    let mut key = Zeroizing::new([0u8; 32]);
    if URL_SAFE_NO_PAD
        .decode_slice(secret, &mut key[..])
        .map_err(|_| INVALID)?
        != 32
    {
        return Err(INVALID);
    }
    Ok((address, key))
}
async fn read_packet(reader: &mut (impl AsyncRead + Unpin), buf: &mut [u8]) -> Result<usize> {
    let n = reader.read_u16().await.map_err(|_| CLOSED)? as usize;
    if n == 0 || n > buf.len() {
        return Err(INVALID);
    }
    reader.read_exact(&mut buf[..n]).await.map_err(|_| CLOSED)?;
    Ok(n)
}
async fn write_packet(writer: &mut (impl AsyncWrite + Unpin), bytes: &[u8]) -> Result<()> {
    writer
        .write_u16(bytes.len() as u16)
        .await
        .map_err(|_| CLOSED)?;
    writer.write_all(bytes).await.map_err(|_| CLOSED)
}

async fn handshake(
    socket: &mut TcpStream,
    host: bool,
    key: &[u8; 32],
    name: &str,
) -> Result<(snow::StatelessTransportState, String, String)> {
    let builder = snow::Builder::new(PROTOCOL.parse().map_err(|_| INVALID)?)
        .psk(0, key)
        .map_err(|_| INVALID)?;
    let mut hs = if host {
        builder.build_responder()
    } else {
        builder.build_initiator()
    }
    .map_err(|_| INVALID)?;
    let mut packet = [0u8; 512];
    let mut peer = [0u8; 512];
    let mut length = 0;
    for sending in [!host, host] {
        if sending {
            let n = hs
                .write_message(name.as_bytes(), &mut packet)
                .map_err(|_| INVALID)?;
            write_packet(socket, &packet[..n]).await?;
        } else {
            let n = read_packet(socket, &mut packet).await?;
            length = hs
                .read_message(&packet[..n], &mut peer)
                .map_err(|_| INVALID)?;
        }
    }
    let other = std::str::from_utf8(&peer[..length]).map_err(|_| INVALID)?;
    if !valid_name(other) {
        return Err(INVALID);
    }
    let hash = hs.get_handshake_hash();
    let code = format!(
        "{:02X}{:02X}-{:02X}{:02X}",
        hash[0], hash[1], hash[2], hash[3]
    );
    Ok((
        hs.into_stateless_transport_mode().map_err(|_| INVALID)?,
        other.to_owned(),
        code,
    ))
}

async fn pair(
    start: Start,
    name: &str,
    emit: &impl Fn(Event) -> Result<()>,
) -> Result<(TcpStream, snow::StatelessTransportState, bool)> {
    let host = matches!(start, Start::Invite { .. });
    let (socket, (state, name, code)) = match start {
        Start::Invite { ip } => {
            let mask = interfaces()?
                .into_iter()
                .find(|(a, _)| *a == ip)
                .ok_or("Select a local network interface.")?
                .1;
            let listener = TcpListener::bind((ip, 0))
                .await
                .map_err(|_| "Cannot open the selected interface.")?;
            let address = listener.local_addr().map_err(|_| CLOSED)?;
            let mut secret = Zeroizing::new([0u8; 32]);
            getrandom::fill(&mut secret[..]).map_err(|_| "Cannot create an invitation.")?;
            emit(Event::Invite {
                invitation: format!("ow1/{address}/{}", URL_SAFE_NO_PAD.encode(&secret[..])),
            })?;
            loop {
                let (mut client, addr) = listener.accept().await.map_err(|_| CLOSED)?;
                if !matches!(addr.ip(),std::net::IpAddr::V4(other) if same_lan(ip,mask,other)) {
                    continue;
                }
                if let Ok(Ok(handshake)) = timeout(
                    Duration::from_secs(5),
                    handshake(&mut client, true, &secret, name),
                )
                .await
                {
                    break (client, handshake);
                }
            }
        }
        Start::Join { invitation: input } => {
            let (address, secret) = invitation(&input)?;
            let mut socket = TcpStream::connect(address).await.map_err(|_| {
                "Cannot reach the host. Check the invitation, local network and firewall."
            })?;
            let handshake = handshake(&mut socket, false, &secret, name).await?;
            (socket, handshake)
        }
    };
    socket.set_nodelay(true).map_err(|_| CLOSED)?;
    emit(Event::Verify { name, code })?;
    Ok((socket, state, host))
}

async fn run(
    start: Start,
    name: String,
    mut actions: mpsc::Receiver<Action>,
    emit: impl Fn(Event) -> Result<()>,
) -> Result<()> {
    let (socket, noise, host) = timeout(PAIRING, pair(start, &name, &emit))
        .await
        .map_err(|_| "Invitation expired. Create a new one.")??;
    let (mut reader, mut writer) = socket.into_split();
    // Require confirmation of the same handshake on both devices before any chat.
    let approve = async {
        if !matches!(actions.recv().await, Some(Action::Approve)) {
            return Err(CLOSED);
        }
        let mut buf = [0; 32];
        let n = noise
            .write_message(0, b"accept", &mut buf)
            .map_err(|_| INVALID)?;
        write_packet(&mut writer, &buf[..n]).await
    };
    let accepted = async {
        let mut buf = [0; 32];
        let n = read_packet(&mut reader, &mut buf).await?;
        let mut out = [0; 32];
        let size = noise
            .read_message(0, &buf[..n], &mut out)
            .map_err(|_| INVALID)?;
        if &out[..size] != b"accept" {
            return Err(INVALID);
        }
        Ok(())
    };
    timeout(PAIRING, async { tokio::try_join!(approve, accepted) })
        .await
        .map_err(|_| "Pairing expired.")??;
    emit(Event::Connected)?;
    let receive = async {
        let mut input = vec![0; LIMIT];
        let mut output = vec![0; LIMIT];
        let mut window = std::time::Instant::now();
        let mut count = 0;
        for seq in 1..u64::MAX {
            let size = timeout(
                Duration::from_secs(45),
                read_packet(&mut reader, &mut input),
            )
            .await
            .map_err(|_| CLOSED)??;
            let n = noise
                .read_message(seq, &input[..size], &mut output)
                .map_err(|_| INVALID)?;
            if window.elapsed() >= Duration::from_secs(1) {
                window = std::time::Instant::now();
                count = 0;
            }
            count += 1;
            if count > 32 {
                return Err("Peer message limit exceeded.");
            }
            if n == 0 {
                continue;
            }
            let message: Message = serde_json::from_slice(&output[..n]).map_err(|_| INVALID)?;
            validate(&message, !host)?;
            emit(Event::Received { message })?;
        }
        Err(CLOSED)
    };
    let send = async {
        let mut output = vec![0; LIMIT];
        for seq in 1..u64::MAX {
            let payload = match timeout(Duration::from_secs(15), actions.recv()).await {
                Ok(Some(Action::Send { message })) => {
                    validate(&message, host)?;
                    serde_json::to_vec(&message).map_err(|_| INVALID)?
                }
                Err(_) => Vec::new(),
                _ => return Err(CLOSED),
            };
            let n = noise
                .write_message(seq, &payload, &mut output)
                .map_err(|_| INVALID)?;
            timeout(
                Duration::from_secs(10),
                write_packet(&mut writer, &output[..n]),
            )
            .await
            .map_err(|_| CLOSED)??;
        }
        Err(CLOSED)
    };
    tokio::select! {result=receive=>result,result=send=>result}
}

#[tauri::command]
pub async fn lan_open(
    hub: tauri::State<'_, Hub>,
    id: String,
    name: String,
    start: Start,
    on_event: Channel<Event>,
) -> Result<()> {
    if uuid::Uuid::parse_str(&id).is_err() || !valid_name(&name) {
        return Err(
            "Use up to 32 letters, numbers, spaces, dots, hyphens or underscores. You, Room and Everyone are reserved.",
        );
    }
    let (tx, rx) = mpsc::channel(16);
    let stop = CancellationToken::new();
    {
        let mut links = hub.0.lock().map_err(|_| CLOSED)?;
        links.retain(|_, (sender, _)| !sender.is_closed());
        if links.len() >= 9 || links.contains_key(&id) {
            return Err("Close an existing connection before inviting another peer.");
        }
        links.insert(id, (tx, stop.clone()));
    }
    tokio::spawn(async move {
        let emit = |event| on_event.send(event).map_err(|_| CLOSED);
        let reason = tokio::select! {
            biased;
            _=stop.cancelled()=> "Connection closed.",
            result=run(start,name,rx,emit)=>result.err().unwrap_or(CLOSED),
        };
        let _ = on_event.send(Event::Closed {
            reason: reason.into(),
        });
    });
    Ok(())
}

#[tauri::command]
pub fn lan_action(hub: tauri::State<'_, Hub>, id: String, action: Action) -> Result<()> {
    let mut links = hub.0.lock().map_err(|_| CLOSED)?;
    if matches!(action, Action::Close) {
        if let Some((_, stop)) = links.remove(&id) {
            stop.cancel();
        }
        return Ok(());
    }
    if let Action::Send { message } = &action {
        validate(message, true)?;
    }
    links
        .get(&id)
        .ok_or(CLOSED)?
        .0
        .try_send(action)
        .map_err(|_| "Connection closed or busy. Try again.")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shares_are_bounded_metadata_and_chunks_not_paths_or_commands() {
        let mut offer = serde_json::json!({"type":"offer","id":Uuid::new_v4(),"name":"brief.pdf","kind":"file","bytes":16000000,"sha256":"a".repeat(64)});
        let check = |value: serde_json::Value| {
            serde_json::from_value::<Message>(value)
                .is_ok_and(|message| validate(&message, false).is_ok())
        };
        assert!(check(offer.clone()));
        offer["bytes"] = 16000001.into();
        assert!(!check(offer.clone()));
        offer["bytes"] = 42.into();
        offer["name"] = "../outside.pdf".into();
        assert!(!check(offer.clone()));
        offer["name"] = "brief.pdf".into();
        offer["command"] = "run".into();
        assert!(!check(offer));
        assert!(validate(
            &Message::Data {
                id: Uuid::new_v4(),
                index: 0,
                data: "A".repeat(8192)
            },
            false
        )
        .is_ok());
        assert!(validate(
            &Message::Data {
                id: Uuid::new_v4(),
                index: 0,
                data: "A".repeat(8193)
            },
            false
        )
        .is_err());
    }
    #[test]
    fn reviews_are_bounded_data_only() {
        let mut data = serde_json::json!({"type":"review","id":Uuid::new_v4(),"reply":null,
            "label":"demo.rs 2-4", "text":"let x = 1;"});
        let check = |data: serde_json::Value| {
            serde_json::from_value::<Message>(data)
                .is_ok_and(|message| validate(&message, false).is_ok())
        };
        assert!(check(data.clone()));
        data["command"] = "run".into();
        assert!(!check(data.clone()));
        data.as_object_mut().unwrap().remove("command");
        data["text"] = "a".repeat(4097).into();
        assert!(!check(data));
    }
    #[test]
    fn only_hosts_can_announce_participants() {
        let roster = Message::Roster {
            names: vec!["Ada".into(), "Mo".into()],
        };
        assert!(validate(&roster, true).is_ok());
        assert!(validate(&roster, false).is_err());
        assert!(!valid_name("Room"));
        assert!(!valid_name("YOU"));
    }
    #[test]
    fn rejects_invalid_addresses_and_relay_impersonation() {
        assert!(!same_lan(
            "192.168.1.2".parse().unwrap(),
            "255.255.255.0".parse().unwrap(),
            "192.168.2.2".parse().unwrap()
        ));
        assert!(invitation(&format!("ow1/8.8.8.8:65534/{}", "A".repeat(43))).is_err());
        assert!(invitation("ow1/localhost:1337/key").is_err());
        assert!(validate(
            &Message::Chat {
                id: Uuid::new_v4(),
                text: "hello".into(),
                direct: false,
                via: Some("Other".into())
            },
            false
        )
        .is_err());
        assert!(validate(
            &Message::Chat {
                id: Uuid::new_v4(),
                text: "X".repeat(4097),
                direct: true,
                via: None
            },
            false
        )
        .is_err());
    }
    #[tokio::test]
    async fn requires_both_approvals_and_rejects_replay() {
        let (ha, hr) = mpsc::channel(8);
        let (ga, gr) = mpsc::channel(8);
        let (h, mut he) = mpsc::unbounded_channel();
        let (g, mut ge) = mpsc::unbounded_channel();
        let host = tokio::spawn(run(
            Start::Invite {
                ip: Ipv4Addr::LOCALHOST,
            },
            "Host".into(),
            hr,
            move |e| h.send(e).map_err(|_| CLOSED),
        ));
        let Event::Invite { invitation: ticket } = he.recv().await.unwrap() else {
            panic!()
        };
        let guest = tokio::spawn(run(
            Start::Join {
                invitation: ticket.clone(),
            },
            "Guest".into(),
            gr,
            move |e| g.send(e).map_err(|_| CLOSED),
        ));
        let Event::Verify {
            code: host_code, ..
        } = he.recv().await.unwrap()
        else {
            panic!()
        };
        let Event::Verify {
            code: guest_code, ..
        } = ge.recv().await.unwrap()
        else {
            panic!()
        };
        assert_eq!(host_code, guest_code);
        ga.send(Action::Approve).await.unwrap();
        assert!(timeout(Duration::from_millis(100), ge.recv())
            .await
            .is_err());
        ha.send(Action::Approve).await.unwrap();
        assert!(matches!(he.recv().await, Some(Event::Connected)));
        assert!(matches!(ge.recv().await, Some(Event::Connected)));
        ga.send(Action::Send {
            message: Message::Chat {
                id: Uuid::new_v4(),
                text: "hello".into(),
                direct: true,
                via: None,
            },
        })
        .await
        .unwrap();
        assert!(
            matches!(he.recv().await,Some(Event::Received{message:Message::Chat{text,direct:true,..}}) if text=="hello")
        );
        let share = Uuid::new_v4();
        ga.send(Action::Send {
            message: Message::Offer {
                id: share,
                name: "brief.txt".into(),
                kind: "file".into(),
                bytes: 3,
                sha256: "a".repeat(64),
            },
        })
        .await
        .unwrap();
        assert!(
            matches!(he.recv().await,Some(Event::Received{message:Message::Offer{id,..}}) if id==share)
        );
        ha.send(Action::Send {
            message: Message::Accept { id: share },
        })
        .await
        .unwrap();
        assert!(
            matches!(ge.recv().await,Some(Event::Received{message:Message::Accept{id}}) if id==share)
        );
        ga.send(Action::Send {
            message: Message::Data {
                id: share,
                index: 0,
                data: "YWJj".into(),
            },
        })
        .await
        .unwrap();
        assert!(
            matches!(he.recv().await,Some(Event::Received{message:Message::Data{id,index:0,data}}) if id==share&&data=="YWJj")
        );
        ga.send(Action::Send {
            message: Message::Complete { id: share },
        })
        .await
        .unwrap();
        assert!(
            matches!(he.recv().await,Some(Event::Received{message:Message::Complete{id}}) if id==share)
        );
        let (addr, _) = invitation(&ticket).unwrap();
        assert!(!matches!(
            timeout(Duration::from_secs(4), TcpStream::connect(addr)).await,
            Ok(Ok(_))
        ));
        drop(ha);
        assert!(host.await.unwrap().is_err());
        assert!(guest.await.unwrap().is_err());
    }
}
