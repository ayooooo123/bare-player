//! Zero-dependency Node-API v8 binding for Node.js, Holepunch Bare, and BareKit mobile worklets.
//!
//! Each JS instance owns an isolated `(WasmState, StreamCache, HostIo)` bundle wrapped in a
//! `napi_external` handle with a GC finalizer. On every call, `ActiveGuard` swaps the instance's
//! state into the crate's thread-local slots in O(1) time and restores them on drop, supporting
//! unlimited concurrent player instances on the same JS thread without touching `controller.rs`.
#![allow(unsafe_code)]

use core::ffi::{c_char, c_void};
use core::ptr;

use crate::abi;
use crate::controller::{self, StreamCache};
use crate::ffi::native_host;
use crate::{StepSlot, WasmState, STATE};

const _: () = assert!(core::mem::size_of::<StepSlot>() == 88);

// ---- Node-API v8 opaque types & constants ----

#[repr(C)]
pub struct NapiEnvOpaque {
    _private: [u8; 0],
}
#[repr(C)]
pub struct NapiValueOpaque {
    _private: [u8; 0],
}
#[repr(C)]
struct NapiRefOpaque {
    _private: [u8; 0],
}
#[repr(C)]
struct NapiCallbackInfoOpaque {
    _private: [u8; 0],
}
#[repr(C)]
struct NapiHandleScopeOpaque {
    _private: [u8; 0],
}

type NapiEnv = *mut NapiEnvOpaque;
type NapiValue = *mut NapiValueOpaque;
type NapiRef = *mut NapiRefOpaque;
type NapiCallbackInfo = *mut NapiCallbackInfoOpaque;
type NapiHandleScope = *mut NapiHandleScopeOpaque;
type NapiStatus = i32;
type NapiCallback = unsafe extern "C" fn(NapiEnv, NapiCallbackInfo) -> NapiValue;
type NapiFinalize = unsafe extern "C" fn(NapiEnv, *mut c_void, *mut c_void);

const NAPI_OK: NapiStatus = 0;
const NAPI_AUTO_LENGTH: usize = usize::MAX;

const NAPI_NUMBER: i32 = 3;
const NAPI_FUNCTION: i32 = 7;
const NAPI_BIGINT: i32 = 9;

const NAPI_UINT8_ARRAY: i32 = 1;

macro_rules! define_napi_imports {
    (
        $(
            fn $name:ident ( $( $arg:ident : $ty:ty ),* $(,)? ) -> $ret:ty ;
        )*
    ) => {
        #[cfg(not(target_os = "windows"))]
        unsafe extern "C" {
            $(
                fn $name ( $( $arg : $ty ),* ) -> $ret ;
            )*
        }

        #[cfg(target_os = "windows")]
        mod win_napi {
            use super::*;
            use core::sync::atomic::{AtomicPtr, Ordering};

            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
                fn GetModuleHandleA(lp_module_name: *const c_char) -> *mut c_void;
                fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const c_char) -> *mut c_void;
            }

            fn resolve_host_symbol(sym: &'static [u8]) -> *mut c_void {
                let cname = sym.as_ptr() as *const c_char;
                let exe = unsafe { GetModuleHandleW(ptr::null()) };
                if !exe.is_null() {
                    let p = unsafe { GetProcAddress(exe, cname) };
                    if !p.is_null() {
                        return p;
                    }
                }
                for dll in [
                    b"bare.dll\0".as_slice(),
                    b"libbare.dll\0".as_slice(),
                    b"node.dll\0".as_slice(),
                    b"libnode.dll\0".as_slice(),
                ] {
                    let h = unsafe { GetModuleHandleA(dll.as_ptr() as *const c_char) };
                    if !h.is_null() {
                        let p = unsafe { GetProcAddress(h, cname) };
                        if !p.is_null() {
                            return p;
                        }
                    }
                }
                ptr::null_mut()
            }

            $(
                #[inline]
                pub(super) unsafe fn $name ( $( $arg : $ty ),* ) -> $ret {
                    static PTR: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());
                    let mut p = PTR.load(Ordering::Relaxed);
                    if p.is_null() {
                        p = resolve_host_symbol(concat!(stringify!($name), "\0").as_bytes());
                        if p.is_null() {
                            return -1;
                        }
                        PTR.store(p, Ordering::Relaxed);
                    }
                    let f: unsafe extern "C" fn( $( $ty ),* ) -> $ret =
                        unsafe { core::mem::transmute(p) };
                    unsafe { f( $( $arg ),* ) }
                }
            )*
        }

        #[cfg(target_os = "windows")]
        use win_napi::*;
    };
}

define_napi_imports! {
    fn napi_create_function(
        env: NapiEnv,
        utf8name: *const c_char,
        length: usize,
        cb: NapiCallback,
        data: *mut c_void,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_set_named_property(
        env: NapiEnv,
        object: NapiValue,
        utf8name: *const c_char,
        value: NapiValue,
    ) -> NapiStatus;
    fn napi_get_cb_info(
        env: NapiEnv,
        cbinfo: NapiCallbackInfo,
        argc: *mut usize,
        argv: *mut NapiValue,
        this_arg: *mut NapiValue,
        data: *mut *mut c_void,
    ) -> NapiStatus;
    fn napi_create_external(
        env: NapiEnv,
        data: *mut c_void,
        finalize_cb: Option<NapiFinalize>,
        finalize_hint: *mut c_void,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_get_value_external(
        env: NapiEnv,
        value: NapiValue,
        result: *mut *mut c_void,
    ) -> NapiStatus;
    fn napi_create_int32(env: NapiEnv, value: i32, result: *mut NapiValue) -> NapiStatus;
    fn napi_create_uint32(env: NapiEnv, value: u32, result: *mut NapiValue) -> NapiStatus;
    fn napi_create_double(env: NapiEnv, value: f64, result: *mut NapiValue) -> NapiStatus;
    fn napi_create_string_utf8(
        env: NapiEnv,
        str_: *const c_char,
        length: usize,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_create_arraybuffer(
        env: NapiEnv,
        byte_length: usize,
        data: *mut *mut c_void,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_create_typedarray(
        env: NapiEnv,
        type_: i32,
        length: usize,
        arraybuffer: NapiValue,
        byte_offset: usize,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_get_value_int32(env: NapiEnv, value: NapiValue, result: *mut i32) -> NapiStatus;
    fn napi_get_value_uint32(env: NapiEnv, value: NapiValue, result: *mut u32) -> NapiStatus;
    fn napi_get_value_double(env: NapiEnv, value: NapiValue, result: *mut f64) -> NapiStatus;
    fn napi_get_value_bool(env: NapiEnv, value: NapiValue, result: *mut bool) -> NapiStatus;
    fn napi_get_value_bigint_uint64(
        env: NapiEnv,
        value: NapiValue,
        result: *mut u64,
        lossless: *mut bool,
    ) -> NapiStatus;
    fn napi_get_value_string_utf8(
        env: NapiEnv,
        value: NapiValue,
        buf: *mut c_char,
        bufsize: usize,
        result: *mut usize,
    ) -> NapiStatus;
    fn napi_get_typedarray_info(
        env: NapiEnv,
        typedarray: NapiValue,
        type_: *mut i32,
        length: *mut usize,
        data: *mut *mut c_void,
        arraybuffer: *mut NapiValue,
        byte_offset: *mut usize,
    ) -> NapiStatus;
    fn napi_is_typedarray(env: NapiEnv, value: NapiValue, result: *mut bool) -> NapiStatus;
    fn napi_typeof(env: NapiEnv, value: NapiValue, result: *mut i32) -> NapiStatus;
    fn napi_get_undefined(env: NapiEnv, result: *mut NapiValue) -> NapiStatus;
    fn napi_get_null(env: NapiEnv, result: *mut NapiValue) -> NapiStatus;
    fn napi_create_reference(
        env: NapiEnv,
        value: NapiValue,
        initial_refcount: u32,
        result: *mut NapiRef,
    ) -> NapiStatus;
    fn napi_delete_reference(env: NapiEnv, ref_: NapiRef) -> NapiStatus;
    fn napi_get_reference_value(
        env: NapiEnv,
        ref_: NapiRef,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_call_function(
        env: NapiEnv,
        recv: NapiValue,
        func: NapiValue,
        argc: usize,
        argv: *const NapiValue,
        result: *mut NapiValue,
    ) -> NapiStatus;
    fn napi_throw_type_error(
        env: NapiEnv,
        code: *const c_char,
        msg: *const c_char,
    ) -> NapiStatus;
    fn napi_open_handle_scope(env: NapiEnv, result: *mut NapiHandleScope) -> NapiStatus;
    fn napi_close_handle_scope(env: NapiEnv, scope: NapiHandleScope) -> NapiStatus;
}

// ---- Per-instance state & RAII activation guard ----

struct NativeInstance {
    state: WasmState,
    cache: StreamCache,
    env: NapiEnv,
    host_len_ref: NapiRef,
    host_read_ref: NapiRef,
    disposed: bool,
}

struct ActiveGuard {
    inst: *mut NativeInstance,
    _host_guard: native_host::HostGuard,
}

impl ActiveGuard {
    unsafe fn enter(env: NapiEnv, inst: *mut NativeInstance) -> Self {
        unsafe {
            (*inst).env = env;
            STATE.with(|cell| {
                core::mem::swap(&mut *cell.borrow_mut(), &mut (*inst).state);
            });
            controller::CACHE.with(|cell| {
                core::mem::swap(&mut *cell.borrow_mut(), &mut (*inst).cache);
            });
            let host_guard = native_host::HostGuard::install(
                inst as *mut c_void,
                host_stream_len_cb,
                host_read_at_cb,
            );
            Self {
                inst,
                _host_guard: host_guard,
            }
        }
    }
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        unsafe {
            controller::CACHE.with(|cell| {
                core::mem::swap(&mut *cell.borrow_mut(), &mut (*self.inst).cache);
            });
            STATE.with(|cell| {
                core::mem::swap(&mut *cell.borrow_mut(), &mut (*self.inst).state);
            });
        }
    }
}

unsafe fn host_stream_len_cb(ctx: *mut c_void) -> u64 {
    if ctx.is_null() {
        return 0;
    }
    let inst = unsafe { &*(ctx as *const NativeInstance) };
    if inst.disposed || inst.env.is_null() || inst.host_len_ref.is_null() {
        return 0;
    }
    let env = inst.env;
    let mut scope: NapiHandleScope = ptr::null_mut();
    if unsafe { napi_open_handle_scope(env, &mut scope) } != NAPI_OK {
        return 0;
    }
    let len = unsafe {
        let mut undef: NapiValue = ptr::null_mut();
        let mut func: NapiValue = ptr::null_mut();
        let mut res: NapiValue = ptr::null_mut();
        if napi_get_undefined(env, &mut undef) == NAPI_OK
            && napi_get_reference_value(env, inst.host_len_ref, &mut func) == NAPI_OK
            && napi_call_function(env, undef, func, 0, ptr::null(), &mut res) == NAPI_OK
        {
            val_u64(env, res).unwrap_or(0)
        } else {
            0
        }
    };
    unsafe {
        napi_close_handle_scope(env, scope);
    }
    len
}

unsafe fn host_read_at_cb(ctx: *mut c_void, offset: u64, dst: &mut [u8]) -> isize {
    if ctx.is_null() || dst.is_empty() {
        return -1;
    }
    let inst = unsafe { &*(ctx as *const NativeInstance) };
    if inst.disposed || inst.env.is_null() || inst.host_read_ref.is_null() {
        return -1;
    }
    let env = inst.env;
    let mut scope: NapiHandleScope = ptr::null_mut();
    if unsafe { napi_open_handle_scope(env, &mut scope) } != NAPI_OK {
        return -1;
    }
    let rc = unsafe {
        let mut undef: NapiValue = ptr::null_mut();
        let mut func: NapiValue = ptr::null_mut();
        let mut off_val: NapiValue = ptr::null_mut();
        let mut len_val: NapiValue = ptr::null_mut();
        let mut res: NapiValue = ptr::null_mut();
        if napi_get_undefined(env, &mut undef) != NAPI_OK
            || napi_get_reference_value(env, inst.host_read_ref, &mut func) != NAPI_OK
            || napi_create_double(env, offset as f64, &mut off_val) != NAPI_OK
            || napi_create_uint32(env, dst.len() as u32, &mut len_val) != NAPI_OK
        {
            -1
        } else {
            let args = [off_val, len_val];
            if napi_call_function(env, undef, func, 2, args.as_ptr(), &mut res) != NAPI_OK {
                -1
            } else {
                let mut vtype: i32 = 0;
                if napi_typeof(env, res, &mut vtype) == NAPI_OK && vtype == NAPI_NUMBER {
                    let mut n: i32 = -1;
                    if napi_get_value_int32(env, res, &mut n) == NAPI_OK {
                        n as isize
                    } else {
                        -1
                    }
                } else if let Some((src_ptr, src_len)) = get_bytes_slice(env, res) {
                    let n = src_len.min(dst.len());
                    if n > 0 && !src_ptr.is_null() {
                        ptr::copy_nonoverlapping(src_ptr, dst.as_mut_ptr(), n);
                    }
                    n as isize
                } else {
                    -1
                }
            }
        }
    };
    unsafe {
        napi_close_handle_scope(env, scope);
    }
    rc
}

unsafe extern "C" fn finalize_instance(
    env: NapiEnv,
    finalize_data: *mut c_void,
    _hint: *mut c_void,
) {
    if finalize_data.is_null() {
        return;
    }
    let mut inst = unsafe { Box::from_raw(finalize_data as *mut NativeInstance) };
    if !inst.host_len_ref.is_null() {
        unsafe {
            napi_delete_reference(env, inst.host_len_ref);
        }
        inst.host_len_ref = ptr::null_mut();
    }
    if !inst.host_read_ref.is_null() {
        unsafe {
            napi_delete_reference(env, inst.host_read_ref);
        }
        inst.host_read_ref = ptr::null_mut();
    }
}

// ---- Value conversion helpers ----

#[inline]
unsafe fn js_undefined(env: NapiEnv) -> NapiValue {
    let mut v: NapiValue = ptr::null_mut();
    unsafe {
        napi_get_undefined(env, &mut v);
    }
    v
}

#[inline]
unsafe fn js_null(env: NapiEnv) -> NapiValue {
    let mut v: NapiValue = ptr::null_mut();
    unsafe {
        napi_get_null(env, &mut v);
    }
    v
}

#[inline]
unsafe fn js_i32(env: NapiEnv, val: i32) -> NapiValue {
    let mut v: NapiValue = ptr::null_mut();
    unsafe {
        napi_create_int32(env, val, &mut v);
    }
    v
}

#[inline]
unsafe fn js_u32(env: NapiEnv, val: u32) -> NapiValue {
    let mut v: NapiValue = ptr::null_mut();
    unsafe {
        napi_create_uint32(env, val, &mut v);
    }
    v
}

#[inline]
unsafe fn js_f64(env: NapiEnv, val: f64) -> NapiValue {
    let mut v: NapiValue = ptr::null_mut();
    unsafe {
        napi_create_double(env, val, &mut v);
    }
    v
}

#[inline]
unsafe fn throw_type_err(env: NapiEnv, msg: &[u8]) -> NapiValue {
    unsafe {
        napi_throw_type_error(env, ptr::null(), msg.as_ptr() as *const c_char);
        js_undefined(env)
    }
}

#[inline]
unsafe fn get_args<const N: usize>(
    env: NapiEnv,
    info: NapiCallbackInfo,
) -> ([NapiValue; N], usize) {
    let mut argv = [ptr::null_mut(); N];
    let mut argc = N;
    unsafe {
        napi_get_cb_info(
            env,
            info,
            &mut argc,
            argv.as_mut_ptr(),
            ptr::null_mut(),
            ptr::null_mut(),
        );
    }
    (argv, argc)
}

#[inline]
unsafe fn get_instance(env: NapiEnv, val: NapiValue) -> Option<*mut NativeInstance> {
    if val.is_null() {
        return None;
    }
    let mut raw: *mut c_void = ptr::null_mut();
    if unsafe { napi_get_value_external(env, val, &mut raw) } != NAPI_OK || raw.is_null() {
        return None;
    }
    let inst = raw as *mut NativeInstance;
    if unsafe { (*inst).disposed } {
        return None;
    }
    Some(inst)
}

#[inline]
unsafe fn val_i32(env: NapiEnv, val: NapiValue) -> i32 {
    let mut out: i32 = 0;
    if !val.is_null() {
        unsafe {
            napi_get_value_int32(env, val, &mut out);
        }
    }
    out
}

#[inline]
unsafe fn val_u32(env: NapiEnv, val: NapiValue) -> u32 {
    let mut out: u32 = 0;
    if !val.is_null() {
        unsafe {
            napi_get_value_uint32(env, val, &mut out);
        }
    }
    out
}

#[inline]
unsafe fn val_f64(env: NapiEnv, val: NapiValue) -> f64 {
    let mut out: f64 = 0.0;
    if !val.is_null() {
        unsafe {
            napi_get_value_double(env, val, &mut out);
        }
    }
    out
}

#[inline]
unsafe fn val_bool(env: NapiEnv, val: NapiValue) -> bool {
    if val.is_null() {
        return false;
    }
    let mut vtype: i32 = 0;
    if unsafe { napi_typeof(env, val, &mut vtype) } == NAPI_OK && vtype == NAPI_NUMBER {
        return unsafe { val_i32(env, val) } != 0;
    }
    let mut out = false;
    unsafe {
        napi_get_value_bool(env, val, &mut out);
    }
    out
}

#[inline]
unsafe fn val_u64(env: NapiEnv, val: NapiValue) -> Option<u64> {
    if val.is_null() {
        return None;
    }
    let mut vtype: i32 = 0;
    if unsafe { napi_typeof(env, val, &mut vtype) } != NAPI_OK {
        return None;
    }
    if vtype == NAPI_BIGINT {
        let mut out: u64 = 0;
        let mut lossless = false;
        if unsafe { napi_get_value_bigint_uint64(env, val, &mut out, &mut lossless) } == NAPI_OK {
            return Some(out);
        }
        return None;
    }
    let mut d: f64 = 0.0;
    if unsafe { napi_get_value_double(env, val, &mut d) } == NAPI_OK && d.is_finite() {
        return Some(if d <= 0.0 { 0 } else { d as u64 });
    }
    None
}

#[inline]
fn typedarray_elem_size(ta_type: i32) -> usize {
    match ta_type {
        0..=2 => 1,  // Int8, Uint8, Uint8Clamped
        3 | 4 => 2,  // Int16, Uint16
        5..=7 => 4,  // Int32, Uint32, Float32
        8..=10 => 8, // Float64, BigInt64, BigUint64
        _ => 1,
    }
}

#[inline]
unsafe fn get_bytes_slice(env: NapiEnv, val: NapiValue) -> Option<(*const u8, usize)> {
    if val.is_null() {
        return None;
    }
    let mut is_ta = false;
    if unsafe { napi_is_typedarray(env, val, &mut is_ta) } != NAPI_OK || !is_ta {
        return None;
    }
    let mut ta_type: i32 = 0;
    let mut len: usize = 0;
    let mut data: *mut c_void = ptr::null_mut();
    if unsafe {
        napi_get_typedarray_info(
            env,
            val,
            &mut ta_type,
            &mut len,
            &mut data,
            ptr::null_mut(),
            ptr::null_mut(),
        )
    } != NAPI_OK
    {
        return None;
    }
    let byte_len = len.saturating_mul(typedarray_elem_size(ta_type));
    Some((data as *const u8, byte_len))
}

#[inline]
unsafe fn get_mut_bytes_slice(env: NapiEnv, val: NapiValue) -> Option<(*mut u8, usize)> {
    let (ptr_c, len) = unsafe { get_bytes_slice(env, val)? };
    Some((ptr_c as *mut u8, len))
}

unsafe fn current_json_string(env: NapiEnv) -> NapiValue {
    let ptr_j = abi::pt_json_ptr();
    let len_j = abi::pt_json_len();
    if ptr_j.is_null() || len_j == 0 {
        return unsafe { js_null(env) };
    }
    let mut out: NapiValue = ptr::null_mut();
    if unsafe { napi_create_string_utf8(env, ptr_j as *const c_char, len_j, &mut out) } != NAPI_OK {
        return unsafe { js_null(env) };
    }
    out
}

unsafe fn write_step_slot_into(env: NapiEnv, dst_val: NapiValue) {
    if let Some((dst_ptr, dst_len)) = unsafe { get_mut_bytes_slice(env, dst_val) } {
        if !dst_ptr.is_null() && dst_len >= core::mem::size_of::<StepSlot>() {
            let src_ptr = abi::pt_step_slot_ptr();
            if !src_ptr.is_null() {
                unsafe {
                    ptr::copy_nonoverlapping(src_ptr, dst_ptr, core::mem::size_of::<StepSlot>());
                }
            }
        }
    }
}

// ---- Exported N-API callbacks ----

unsafe extern "C" fn fn_create_instance(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, argc) = unsafe { get_args::<2>(env, info) };
    let mut host_len_ref: NapiRef = ptr::null_mut();
    let mut host_read_ref: NapiRef = ptr::null_mut();

    if argc >= 1 && !argv[0].is_null() {
        let mut t: i32 = 0;
        if unsafe { napi_typeof(env, argv[0], &mut t) } == NAPI_OK && t == NAPI_FUNCTION {
            unsafe {
                napi_create_reference(env, argv[0], 1, &mut host_len_ref);
            }
        }
    }
    if argc >= 2 && !argv[1].is_null() {
        let mut t: i32 = 0;
        if unsafe { napi_typeof(env, argv[1], &mut t) } == NAPI_OK && t == NAPI_FUNCTION {
            unsafe {
                napi_create_reference(env, argv[1], 1, &mut host_read_ref);
            }
        }
    }

    let inst = Box::new(NativeInstance {
        state: WasmState::default(),
        cache: StreamCache::default(),
        env,
        host_len_ref,
        host_read_ref,
        disposed: false,
    });
    let raw = Box::into_raw(inst);
    let mut ext: NapiValue = ptr::null_mut();
    if unsafe {
        napi_create_external(
            env,
            raw as *mut c_void,
            Some(finalize_instance),
            ptr::null_mut(),
            &mut ext,
        )
    } != NAPI_OK
    {
        unsafe {
            finalize_instance(env, raw as *mut c_void, ptr::null_mut());
            return throw_type_err(env, b"Failed to create native player handle\0");
        }
    }
    ext
}

unsafe extern "C" fn fn_dispose_instance(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, argc) = unsafe { get_args::<1>(env, info) };
    if argc < 1 {
        return unsafe { js_undefined(env) };
    }
    let mut raw: *mut c_void = ptr::null_mut();
    if unsafe { napi_get_value_external(env, argv[0], &mut raw) } == NAPI_OK && !raw.is_null() {
        let inst = unsafe { &mut *(raw as *mut NativeInstance) };
        if !inst.disposed {
            inst.disposed = true;
            inst.state = WasmState::default();
            inst.cache = StreamCache::default();
            if !inst.host_len_ref.is_null() {
                unsafe {
                    napi_delete_reference(env, inst.host_len_ref);
                }
                inst.host_len_ref = ptr::null_mut();
            }
            if !inst.host_read_ref.is_null() {
                unsafe {
                    napi_delete_reference(env, inst.host_read_ref);
                }
                inst.host_read_ref = ptr::null_mut();
            }
        }
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_abi_json(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_null(env) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    abi::pt_abi_json();
    unsafe { current_json_string(env) }
}

unsafe extern "C" fn fn_read_json(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_null(env) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { current_json_string(env) }
}

unsafe extern "C" fn fn_open(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, argc) = unsafe { get_args::<2>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let mut ext_buf = [0u8; 64];
    let mut ext_len: usize = 0;
    if argc >= 2 && !argv[1].is_null() {
        let mut written: usize = 0;
        if unsafe {
            napi_get_value_string_utf8(
                env,
                argv[1],
                ext_buf.as_mut_ptr() as *mut c_char,
                ext_buf.len(),
                &mut written,
            )
        } == NAPI_OK
        {
            ext_len = written.min(ext_buf.len().saturating_sub(1));
        }
    }
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    let rc = if ext_len > 0 {
        unsafe { abi::pt_open(ext_buf.as_ptr(), ext_len) }
    } else {
        unsafe { abi::pt_open(ptr::null(), 0) }
    };
    unsafe { js_i32(env, rc) }
}

unsafe extern "C" fn fn_configure(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<5>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let v = unsafe { val_i32(env, argv[1]) };
    let a = unsafe { val_i32(env, argv[2]) };
    let s = unsafe { val_i32(env, argv[3]) };
    let m = unsafe { val_i32(env, argv[4]) };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_configure(v, a, s, m)) }
}

unsafe extern "C" fn fn_set_audio_mse(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let enabled = i32::from(unsafe { val_bool(env, argv[1]) });
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_set_audio_mse(enabled);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_set_sub_stream(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let idx = unsafe { val_i32(env, argv[1]) };
    let cur_secs = unsafe { val_f64(env, argv[2]) };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_set_sub_stream(idx, cur_secs)) }
}

unsafe extern "C" fn fn_prepare_mkv_cues(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_prepare_mkv_cues()) }
}

unsafe extern "C" fn fn_inject_mkv_cue(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, 0) };
    };
    let time_secs = unsafe { val_f64(env, argv[1]) };
    let cluster_off = unsafe { val_u64(env, argv[2]).unwrap_or(0) };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_inject_mkv_cue(time_secs, cluster_off)) }
}

unsafe extern "C" fn fn_seek_hint(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, 0) };
    };
    let target = unsafe { val_f64(env, argv[1]) };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_seek_hint(target)) }
}

unsafe extern "C" fn fn_seek_ex(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<4>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let target = unsafe { val_f64(env, argv[1]) };
    let snap = i32::from(unsafe { val_bool(env, argv[2]) });
    let emit_init = i32::from(unsafe { val_bool(env, argv[3]) });
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_seek_ex(target, snap, emit_init)) }
}

unsafe extern "C" fn fn_seek_cluster_off(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<6>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let target = unsafe { val_f64(env, argv[1]) };
    let cluster_off = unsafe { val_u64(env, argv[2]).unwrap_or(0) };
    let cue_time = unsafe { val_f64(env, argv[3]) };
    let snap = i32::from(unsafe { val_bool(env, argv[4]) });
    let emit_init = i32::from(unsafe { val_bool(env, argv[5]) });
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe {
        js_i32(
            env,
            abi::pt_seek_cluster_off(target, cluster_off, cue_time, snap, emit_init),
        )
    }
}

unsafe extern "C" fn fn_set_clock(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let secs = unsafe { val_f64(env, argv[1]) };
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_set_clock(secs);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_set_hidden(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let hidden = i32::from(unsafe { val_bool(env, argv[1]) });
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_set_hidden(hidden);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_set_media_bps(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let bps = unsafe { val_f64(env, argv[1]) };
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_ctrl_set_media_bps(bps);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_set_net_bps(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let bps = unsafe { val_f64(env, argv[1]) };
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_ctrl_set_net_bps(bps);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_step(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_step()) }
}

unsafe extern "C" fn fn_step_fast(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, argc) = unsafe { get_args::<10>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let now_wall_ms = unsafe { val_f64(env, argv[1]) };
    let clock_playing = i32::from(unsafe { val_bool(env, argv[2]) });
    let streaming_mode = i32::from(unsafe { val_bool(env, argv[3]) });
    let page_hidden = i32::from(unsafe { val_bool(env, argv[4]) });
    let stream_len = unsafe { val_u64(env, argv[5]).unwrap_or(0) };
    let now_perf_ms = unsafe { val_f64(env, argv[6]) };
    let wc_span_sec = unsafe { val_f64(env, argv[7]) };
    let wc_in_flight = unsafe { val_u32(env, argv[8]) };

    let _g = unsafe { ActiveGuard::enter(env, inst) };
    let code = abi::pt_step_fast(
        now_wall_ms,
        clock_playing,
        streaming_mode,
        page_hidden,
        stream_len,
        now_perf_ms,
        wc_span_sec,
        wc_in_flight,
    );
    if argc >= 10 && !argv[9].is_null() {
        unsafe {
            write_step_slot_into(env, argv[9]);
        }
    }
    unsafe { js_i32(env, code) }
}

unsafe extern "C" fn fn_read_step_slot(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, argc) = unsafe { get_args::<2>(env, info) };
    if argc >= 2 {
        if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
            let _g = unsafe { ActiveGuard::enter(env, inst) };
            unsafe {
                write_step_slot_into(env, argv[1]);
            }
        }
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_copy_out(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        let mut ab: NapiValue = ptr::null_mut();
        let mut data: *mut c_void = ptr::null_mut();
        let mut ta: NapiValue = ptr::null_mut();
        unsafe {
            napi_create_arraybuffer(env, 0, &mut data, &mut ab);
            napi_create_typedarray(env, NAPI_UINT8_ARRAY, 0, ab, 0, &mut ta);
        }
        return ta;
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    let len = abi::pt_out_len();
    let mut ab: NapiValue = ptr::null_mut();
    let mut ab_data: *mut c_void = ptr::null_mut();
    let mut ta: NapiValue = ptr::null_mut();
    if unsafe { napi_create_arraybuffer(env, len, &mut ab_data, &mut ab) } != NAPI_OK {
        return unsafe { js_undefined(env) };
    }
    if len > 0 && !ab_data.is_null() {
        // SAFETY: the new ArrayBuffer contains len initialized bytes, writable
        // exclusively here until the typed array is returned to JS.
        let dst = unsafe { std::slice::from_raw_parts_mut(ab_data.cast::<u8>(), len) };
        STATE.with(|cell| cell.borrow().out_buf.copy_to(dst));
    }
    unsafe {
        napi_create_typedarray(env, NAPI_UINT8_ARRAY, len, ab, 0, &mut ta);
    }
    ta
}

unsafe extern "C" fn fn_out_pts(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_f64(env, 0.0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_f64(env, abi::pt_out_pts()) }
}

unsafe extern "C" fn fn_out_dur(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_f64(env, 0.0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_f64(env, abi::pt_out_dur()) }
}

unsafe extern "C" fn fn_out_w(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_w()) }
}

unsafe extern "C" fn fn_out_h(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_h()) }
}

unsafe extern "C" fn fn_out_x(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_out_x()) }
}

unsafe extern "C" fn fn_out_y(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_out_y()) }
}

unsafe extern "C" fn fn_out_cw(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_cw()) }
}

unsafe extern "C" fn fn_out_ch(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_ch()) }
}

unsafe extern "C" fn fn_out_rate(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_rate()) }
}

unsafe extern "C" fn fn_out_samples(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_samples()) }
}

unsafe extern "C" fn fn_out_len(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_out_len() as u32) }
}

unsafe extern "C" fn fn_close(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_close();
    }
    unsafe { js_undefined(env) }
}

// ---- StreamCache methods ----

unsafe extern "C" fn fn_cache_clear_all(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_cache_clear_all();
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_reset_stream(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_cache_reset_stream();
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_set_stream_len(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let stream_len = unsafe { val_u64(env, argv[1]).unwrap_or(0) };
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_cache_set_stream_len(stream_len);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_put_head(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        if let Some((ptr_b, len_b)) = unsafe { get_bytes_slice(env, argv[1]) } {
            if len_b > 0 && !ptr_b.is_null() {
                let _g = unsafe { ActiveGuard::enter(env, inst) };
                unsafe {
                    abi::pt_cache_put_head(ptr_b, len_b);
                }
            }
        }
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_put_tail(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let start = unsafe { val_u64(env, argv[1]).unwrap_or(0) };
        if let Some((ptr_b, len_b)) = unsafe { get_bytes_slice(env, argv[2]) } {
            if len_b > 0 && !ptr_b.is_null() {
                let _g = unsafe { ActiveGuard::enter(env, inst) };
                unsafe {
                    abi::pt_cache_put_tail(start, ptr_b, len_b);
                }
            }
        }
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_set_partial(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let start = unsafe { val_u64(env, argv[1]).unwrap_or(0) };
        if let Some((ptr_b, len_b)) = unsafe { get_bytes_slice(env, argv[2]) } {
            if len_b > 0 && !ptr_b.is_null() {
                let _g = unsafe { ActiveGuard::enter(env, inst) };
                unsafe {
                    abi::pt_cache_set_partial(start, ptr_b, len_b);
                }
            }
        }
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_append_partial(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let start = unsafe { val_u64(env, argv[1]).unwrap_or(0) };
        if let Some((ptr_b, len_b)) = unsafe { get_bytes_slice(env, argv[2]) } {
            if len_b > 0 && !ptr_b.is_null() {
                let _g = unsafe { ActiveGuard::enter(env, inst) };
                unsafe {
                    abi::pt_cache_append_partial(start, ptr_b, len_b);
                }
            }
        }
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_set_prewarm(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let start = unsafe { val_u64(env, argv[1]).unwrap_or(0) };
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        if let Some((ptr_b, len_b)) = unsafe { get_bytes_slice(env, argv[2]) } {
            if len_b > 0 && !ptr_b.is_null() {
                unsafe {
                    abi::pt_cache_set_prewarm(start, ptr_b, len_b);
                }
                return unsafe { js_undefined(env) };
            }
        }
        abi::pt_cache_clear_prewarm();
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_clear_prewarm(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_cache_clear_prewarm();
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_promote_prewarm(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_cache_promote_prewarm()) }
}

unsafe extern "C" fn fn_cache_put_block(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let idx = unsafe { val_u32(env, argv[1]) };
    let Some((ptr_b, len_b)) = (unsafe { get_bytes_slice(env, argv[2]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    if len_b == 0 || ptr_b.is_null() {
        return unsafe { js_i32(env, -1) };
    }
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    let evicted = unsafe { abi::pt_cache_put_block(idx, ptr_b, len_b) };
    unsafe { js_i32(env, evicted) }
}

unsafe extern "C" fn fn_cache_put_chunk(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<5>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let idx = unsafe { val_u32(env, argv[1]) };
    let write_off = unsafe { val_u32(env, argv[2]) as usize };
    let Some((ptr_b, len_b)) = (unsafe { get_bytes_slice(env, argv[3]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let complete = i32::from(unsafe { val_bool(env, argv[4]) });
    if len_b == 0 || ptr_b.is_null() {
        return unsafe { js_i32(env, -1) };
    }
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    let dst = abi::pt_cache_alloc_chunk(idx, write_off, len_b);
    if dst.is_null() {
        return unsafe { js_i32(env, -1) };
    }
    unsafe {
        ptr::copy_nonoverlapping(ptr_b, dst, len_b);
    }
    let evicted = abi::pt_cache_commit_chunk(idx, write_off + len_b, complete);
    unsafe { js_i32(env, evicted) }
}

unsafe extern "C" fn fn_cache_block_state(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<2>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let idx = unsafe { val_u32(env, argv[1]) };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_cache_block_state(idx)) }
}

unsafe extern "C" fn fn_cache_block_count(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_cache_block_count()) }
}

unsafe extern "C" fn fn_cache_bytes(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_cache_bytes()) }
}

unsafe extern "C" fn fn_cache_set_inflight(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<3>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let idx = unsafe { val_u32(env, argv[1]) };
        let active = i32::from(unsafe { val_bool(env, argv[2]) });
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_cache_set_inflight(idx, active);
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_clear_inflight(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    if let Some(inst) = unsafe { get_instance(env, argv[0]) } {
        let _g = unsafe { ActiveGuard::enter(env, inst) };
        abi::pt_cache_clear_inflight();
    }
    unsafe { js_undefined(env) }
}

unsafe extern "C" fn fn_cache_take_read_req(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_cache_take_read_req()) }
}

unsafe extern "C" fn fn_cache_seek_offset(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_f64(env, -1.0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_f64(env, abi::pt_cache_seek_offset() as f64) }
}

unsafe extern "C" fn fn_cache_last_posted_block(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_i32(env, -1) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_i32(env, abi::pt_cache_last_posted_block()) }
}

unsafe extern "C" fn fn_cache_should_yield(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<5>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let streaming = i32::from(unsafe { val_bool(env, argv[1]) });
    let hidden = i32::from(unsafe { val_bool(env, argv[2]) });
    let stream_len = unsafe { val_u64(env, argv[3]).unwrap_or(0) };
    let now_ms = unsafe { val_f64(env, argv[4]) };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe {
        js_u32(
            env,
            abi::pt_cache_should_yield(streaming, hidden, stream_len, now_ms),
        )
    }
}

unsafe extern "C" fn fn_cache_miss_offset(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_f64(env, 0.0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_f64(env, abi::pt_cache_miss_offset() as f64) }
}

unsafe extern "C" fn fn_cache_miss_len(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let (argv, _) = unsafe { get_args::<1>(env, info) };
    let Some(inst) = (unsafe { get_instance(env, argv[0]) }) else {
        return unsafe { js_u32(env, 0) };
    };
    let _g = unsafe { ActiveGuard::enter(env, inst) };
    unsafe { js_u32(env, abi::pt_cache_miss_len()) }
}

// ---- Module registration (Node.js + Holepunch Bare / BareKit) ----

unsafe fn export_fn(
    env: NapiEnv,
    exports: NapiValue,
    name: &'static [u8],
    cb: NapiCallback,
) {
    let mut func: NapiValue = ptr::null_mut();
    let cname = name.as_ptr() as *const c_char;
    if unsafe { napi_create_function(env, cname, NAPI_AUTO_LENGTH, cb, ptr::null_mut(), &mut func) }
        == NAPI_OK
    {
        unsafe {
            napi_set_named_property(env, exports, cname, func);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    8
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(
    env: NapiEnv,
    exports: NapiValue,
) -> NapiValue {
    let table: &[(&'static [u8], NapiCallback)] = &[
        (b"createInstance\0", fn_create_instance),
        (b"disposeInstance\0", fn_dispose_instance),
        (b"abiJson\0", fn_abi_json),
        (b"readJson\0", fn_read_json),
        (b"open\0", fn_open),
        (b"configure\0", fn_configure),
        (b"setAudioMse\0", fn_set_audio_mse),
        (b"setSubStream\0", fn_set_sub_stream),
        (b"prepareMkvCues\0", fn_prepare_mkv_cues),
        (b"injectMkvCue\0", fn_inject_mkv_cue),
        (b"seekHint\0", fn_seek_hint),
        (b"seekEx\0", fn_seek_ex),
        (b"seekClusterOff\0", fn_seek_cluster_off),
        (b"setClock\0", fn_set_clock),
        (b"setHidden\0", fn_set_hidden),
        (b"setMediaBps\0", fn_set_media_bps),
        (b"setNetBps\0", fn_set_net_bps),
        (b"step\0", fn_step),
        (b"stepFast\0", fn_step_fast),
        (b"readStepSlot\0", fn_read_step_slot),
        (b"copyOut\0", fn_copy_out),
        (b"outPts\0", fn_out_pts),
        (b"outDur\0", fn_out_dur),
        (b"outW\0", fn_out_w),
        (b"outH\0", fn_out_h),
        (b"outX\0", fn_out_x),
        (b"outY\0", fn_out_y),
        (b"outCw\0", fn_out_cw),
        (b"outCh\0", fn_out_ch),
        (b"outRate\0", fn_out_rate),
        (b"outSamples\0", fn_out_samples),
        (b"outLen\0", fn_out_len),
        (b"close\0", fn_close),
        (b"cacheClearAll\0", fn_cache_clear_all),
        (b"cacheResetStream\0", fn_cache_reset_stream),
        (b"cacheSetStreamLen\0", fn_cache_set_stream_len),
        (b"cachePutHead\0", fn_cache_put_head),
        (b"cachePutTail\0", fn_cache_put_tail),
        (b"cacheSetPartial\0", fn_cache_set_partial),
        (b"cacheAppendPartial\0", fn_cache_append_partial),
        (b"cacheSetPrewarm\0", fn_cache_set_prewarm),
        (b"cacheClearPrewarm\0", fn_cache_clear_prewarm),
        (b"cachePromotePrewarm\0", fn_cache_promote_prewarm),
        (b"cachePutBlock\0", fn_cache_put_block),
        (b"cachePutChunk\0", fn_cache_put_chunk),
        (b"cacheBlockState\0", fn_cache_block_state),
        (b"cacheBlockCount\0", fn_cache_block_count),
        (b"cacheBytes\0", fn_cache_bytes),
        (b"cacheSetInflight\0", fn_cache_set_inflight),
        (b"cacheClearInflight\0", fn_cache_clear_inflight),
        (b"cacheTakeReadReq\0", fn_cache_take_read_req),
        (b"cacheSeekOffset\0", fn_cache_seek_offset),
        (b"cacheLastPostedBlock\0", fn_cache_last_posted_block),
        (b"cacheShouldYield\0", fn_cache_should_yield),
        (b"cacheMissOffset\0", fn_cache_miss_offset),
        (b"cacheMissLen\0", fn_cache_miss_len),
    ];
    for &(name, cb) in table {
        unsafe {
            export_fn(env, exports, name, cb);
        }
    }
    exports
}
