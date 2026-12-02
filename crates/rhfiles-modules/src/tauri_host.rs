use crate::{native::Reply, Registry, Transport};
use std::borrow::Cow;
use tauri::{
    ipc::{Invoke, InvokeBody, Response},
    Runtime,
};

pub fn registry<R: Runtime>() -> Registry<Invoke<R>> {
    Registry::with_transport(Transport {
        input: |message: &Invoke<R>| match message.message.payload() {
            InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
            InvokeBody::Json(value) => serde_json::to_vec(value)
                .map(Cow::Owned)
                .map_err(|e| e.to_string()),
        },
        complete: |message, reply| match reply {
            Reply::Json(bytes) => match serde_json::from_slice::<serde_json::Value>(&bytes) {
                Ok(value) => message.resolver.resolve(value),
                Err(error) => message.resolver.reject(error.to_string()),
            },
            Reply::Binary(bytes) => message.resolver.resolve(Response::new(bytes)),
            Reply::Error(error) => message.resolver.reject(error),
        },
    })
}
