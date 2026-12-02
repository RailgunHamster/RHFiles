//! Process-local control messages for a file server loaded independently of
//! the desktop's one authoritative membership store.
use super::*;
use serde_json::{Value, json};

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    PublicKey,
    State,
    Packet {
        id: String,
    },
    Advertise {
        server: Server,
    },
    Accept {
        id: String,
        packet: Packet,
        peer: String,
    },
    Access {
        id: String,
        peer: String,
        files: bool,
    },
    Binding {
        id: String,
        peer: String,
    },
    SignServerProof {
        message: String,
    },
    Approve {
        id: String,
        request: Signed,
        invite: bool,
    },
    RequireInviter {
        id: String,
    },
}

impl Request {
    pub fn execute(self, groups: &Groups) -> Result<Value> {
        Ok(match self {
            Self::PublicKey => json!(groups.public_key()),
            Self::State => groups.state()?,
            Self::Packet { id } => json!(groups.packet(&id)?),
            Self::Advertise { server } => {
                groups.advertise(server)?;
                Value::Null
            }
            Self::Accept { id, packet, peer } => {
                json!(groups.accept_verified(&id, &packet, &peer)?)
            }
            Self::Binding { id, peer } => json!(groups.compatibility_binding(&id, &peer)?),
            Self::Access { id, peer, files } => {
                let doc = groups.doc.lock().map_err(|_| bad("设备组状态不可用"))?;
                let g = doc.groups.get(&id).ok_or_else(|| bad("设备组不存在"))?;
                g.member(&peer)?;
                g.member(&groups.device_id())?;
                if files && !g.enabled {
                    return Err(Error::new("forbidden", "本机未向此设备组开放文件服务"));
                }
                json!((&g.permissions, &g.auth_epoch))
            }
            Self::Approve {
                id,
                request,
                invite,
            } => json!(groups.approve(&id, &request, invite)?),
            Self::RequireInviter { id } => {
                groups.require_inviter(&id)?;
                Value::Null
            }
            Self::SignServerProof { message } => {
                let message = decode(&message)?;
                let payload = message
                    .strip_prefix(DOMAIN)
                    .ok_or_else(|| bad("设备身份签名域无效"))?;
                let claims: Claims =
                    serde_json::from_slice(payload).map_err(|_| bad("无效设备组证明"))?;
                if claims.kind != "server-auth"
                    || claims.nonce.len() != 43
                    || decode(&claims.nonce)?.len() != 32
                    || claims.label.len() != 64
                    || !claims.label.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err(bad("仅允许签署设备组服务端挑战"));
                }
                let proof = groups.server_proof(&claims.group, &claims.nonce, &claims.label)?;
                if decode(&proof.payload)? != payload {
                    return Err(bad("服务端挑战不匹配"));
                }
                json!(proof.signature)
            }
        })
    }
}
