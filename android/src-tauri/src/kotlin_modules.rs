use jni::{
    objects::{JObject, JString, JValue},
    sys::{jboolean, jobject},
    JNIEnv,
};
use rhfiles_modules::{native::Reply, Registry, Transport};
use std::{collections::HashSet, sync::OnceLock};

// No Activity, JNIEnv or Java global reference is retained by the registry.
struct Invocation {
    env: *mut jni::sys::JNIEnv,
    target: jobject,
}

impl Invocation {
    fn input(&self) -> Result<std::borrow::Cow<'_, [u8]>, String> {
        // JNI locals are borrowed for this single synchronous bridge call.
        unsafe {
            let mut env = JNIEnv::from_raw(self.env).map_err(|e| e.to_string())?;
            let target = JObject::from_raw(self.target);
            let array = env
                .call_method(target, "input", "()[B", &[])
                .and_then(|v| v.l())
                .map_err(|e| e.to_string())?;
            env.convert_byte_array(jni::objects::JByteArray::from(array))
                .map(std::borrow::Cow::Owned)
                .map_err(|e| e.to_string())
        }
    }

    fn complete(self, reply: Reply) {
        let (status, bytes) = match reply {
            Reply::Json(bytes) => (1, bytes),
            Reply::Binary(bytes) => (2, bytes),
            Reply::Error(error) => (-2, error.into_bytes()),
        };
        unsafe {
            let Ok(mut env) = JNIEnv::from_raw(self.env) else {
                return;
            };
            let Ok(array) = env.byte_array_from_slice(&bytes) else {
                return;
            };
            let target = JObject::from_raw(self.target);
            let _ = env.call_method(
                target,
                "complete",
                "(I[B)V",
                &[JValue::Int(status), JValue::Object(array.as_ref())],
            );
        }
    }

    fn run(self, slot: usize) -> bool {
        // Both are local references on the calling thread; dispatch is synchronous.
        unsafe {
            let Ok(mut env) = JNIEnv::from_raw(self.env) else {
                return false;
            };
            let target = JObject::from_raw(self.target);
            env.call_method(&target, "execute", "(I)V", &[JValue::Int(slot as i32)])
                .is_ok()
        }
    }
}

type Schema = Vec<(String, Vec<String>)>;
type Surface = OnceLock<(Schema, Registry<Invocation>)>;
static SURFACES: [Surface; 3] = [const { OnceLock::new() }; 3];

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_FeatureBridge_bind(
    mut env: JNIEnv,
    _: JObject,
    scope: i32,
    catalog: JString,
) {
    let mut bind = || -> Option<()> {
        let surface = SURFACES.get(scope as usize)?;
        let text: String = env.get_string(&catalog).ok()?.into();
        let schema: Schema = serde_json::from_str(&text).ok()?;
        let mut groups = HashSet::new();
        let mut commands = HashSet::new();
        for (name, ops) in &schema {
            if name.is_empty()
                || ops.is_empty()
                || !groups.insert(name)
                || ops.iter().any(|op| op.is_empty() || !commands.insert(op))
            {
                return None;
            }
        }
        let (active, _) = surface.get_or_init(|| {
            let mut modules = Registry::with_transport(Transport {
                input: Invocation::input,
                complete: Invocation::complete,
            });
            let mut offset = 0;
            for (name, ops) in &schema {
                let base = offset;
                let keys: Vec<_> = ops.iter().map(String::as_str).collect();
                modules.register(name, &keys, move |slot, call: Invocation| {
                    call.run(base + slot)
                });
                offset += ops.len();
            }
            (schema.clone(), modules)
        });
        (active == &schema).then_some(())
    };
    if bind().is_none() {
        let _ = env.throw_new(
            "java/lang/IllegalStateException",
            "Invalid Android module catalog",
        );
    }
}

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_FeatureBridge_invoke(
    mut env: JNIEnv,
    _: JObject,
    scope: i32,
    operation: JString,
    target: JObject,
) -> jboolean {
    let Some((_, modules)) = SURFACES.get(scope as usize).and_then(OnceLock::get) else {
        return 0;
    };
    let Ok(name) = env.get_string(&operation) else {
        return 0;
    };
    let Ok(name) = name.to_str() else { return 0 };
    modules.dispatch(
        name,
        Invocation {
            env: env.get_raw(),
            target: target.into_raw(),
        },
    ) as jboolean
}
