//! Le signal HID Invert existe en survol, même si WebView2 ne signale
//! le bouton 5 qu'au contact. Seul le début de l'inversion est transmis.
use std::{cell::RefCell, mem::size_of, ptr};
use tauri::{Emitter, WebviewWindow};
use windows_sys::Win32::{
    Devices::HumanInterfaceDevice::*,
    Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Input::*,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{WM_ACTIVATEAPP, WM_INPUT, WM_NCDESTROY},
    },
};

#[derive(Default)]
struct Pen {
    device: usize,
    descriptor: Vec<usize>,
    inverted: bool,
}

thread_local! {
    static PEN: RefCell<Pen> = RefCell::new(Pen::default());
}

impl Pen {
    fn update(&mut self, usages: &[u16]) -> bool {
        let inverted = usages.contains(&HID_USAGE_DIGITIZER_INVERT);
        let pressed = inverted
            && !self.inverted
            && !usages.contains(&HID_USAGE_DIGITIZER_TIP_SWITCH)
            && !usages.contains(&HID_USAGE_DIGITIZER_ERASER);
        self.inverted = inverted;
        pressed
    }

    fn load_descriptor(&mut self, device: HANDLE) -> bool {
        if self.device == device as usize && !self.descriptor.is_empty() {
            return true;
        }
        let mut len = 0;
        // Le descripteur est opaque et doit rester aligné pendant HidP_GetUsages.
        unsafe {
            if GetRawInputDeviceInfoW(device, RIDI_PREPARSEDDATA, ptr::null_mut(), &mut len)
                == u32::MAX
                || len == 0
                || len > 1024 * 1024
            {
                return false;
            }
            let mut data = vec![0usize; (len as usize).div_ceil(size_of::<usize>())];
            if GetRawInputDeviceInfoW(
                device,
                RIDI_PREPARSEDDATA,
                data.as_mut_ptr().cast(),
                &mut len,
            ) == u32::MAX
            {
                return false;
            }
            self.descriptor = data;
        }
        self.device = device as usize;
        self.inverted = false;
        true
    }

    fn read(&mut self, input: HRAWINPUT) -> bool {
        // Tampon aligné, sans allocation par mouvement. Ignorer les paquets
        // incomplets ou trop grands et laisser les PointerEvents fonctionner.
        let mut buf = [0usize; 128];
        let mut capacity = std::mem::size_of_val(&buf) as u32;
        let header = size_of::<RAWINPUTHEADER>();
        let len = unsafe {
            GetRawInputData(
                input,
                RID_INPUT,
                buf.as_mut_ptr().cast(),
                &mut capacity,
                header as u32,
            )
        } as usize;
        let offset = header + 8;
        if len < offset || len > std::mem::size_of_val(&buf) {
            return false;
        }
        let info = unsafe { &*buf.as_ptr().cast::<RAWINPUTHEADER>() };
        if info.dwType != RIM_TYPEHID || !self.load_descriptor(info.hDevice) {
            return false;
        }
        // RAWHID est suivi de dwCount rapports de dwSizeHid octets.
        let raw = unsafe { std::slice::from_raw_parts_mut(buf.as_mut_ptr().cast::<u8>(), len) };
        let size = u32::from_ne_bytes(raw[header..header + 4].try_into().unwrap()) as usize;
        let count = u32::from_ne_bytes(raw[header + 4..offset].try_into().unwrap()) as usize;
        if size == 0 || count > (len - offset) / size {
            return false;
        }
        let mut pressed = false;
        for report in raw[offset..].chunks_exact_mut(size).take(count) {
            let mut usages = [0u16; 32];
            let mut n = usages.len() as u32;
            let status = unsafe {
                HidP_GetUsages(
                    HidP_Input,
                    HID_USAGE_PAGE_DIGITIZER,
                    0,
                    usages.as_mut_ptr(),
                    &mut n,
                    self.descriptor.as_ptr() as isize,
                    report.as_mut_ptr(),
                    size as u32,
                )
            };
            if status == HIDP_STATUS_SUCCESS && n as usize <= usages.len() {
                pressed |= self.update(&usages[..n as usize]);
            }
        }
        pressed
    }
}

unsafe extern "system" fn on_message(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    match msg {
        WM_INPUT if wp == 0 => {
            if PEN.with(|pen| pen.borrow_mut().read(lp as HRAWINPUT)) {
                let window = &*(data as *const WebviewWindow);
                let _ = window.emit("inkflow://pen-eraser-hover", ());
            }
        }
        WM_ACTIVATEAPP if wp == 0 => PEN.with(|pen| *pen.borrow_mut() = Pen::default()),
        WM_NCDESTROY => {
            RemoveWindowSubclass(hwnd, Some(on_message), id);
            drop(Box::from_raw(data as *mut WebviewWindow));
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

pub fn install(window: &WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = handle.0;
    // Aucun INPUTSINK : seulement le stylet, application au premier plan.
    let device = RAWINPUTDEVICE {
        usUsagePage: HID_USAGE_PAGE_DIGITIZER,
        usUsage: HID_USAGE_DIGITIZER_PEN,
        dwFlags: 0,
        hwndTarget: hwnd,
    };
    unsafe {
        if RegisterRawInputDevices(&device, 1, size_of::<RAWINPUTDEVICE>() as u32) == 0 {
            eprintln!("[InkFlow] Survol HID du stylet indisponible");
            return;
        }
        // La fenêtre garde cette référence jusqu'à WM_NCDESTROY.
        let data = Box::into_raw(Box::new(window.clone()));
        if SetWindowSubclass(hwnd, Some(on_message), 1, data as usize) == 0 {
            drop(Box::from_raw(data));
            eprintln!("[InkFlow] Écoute du stylet indisponible");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_press_per_hover_without_contact() {
        let mut pen = Pen::default();
        let hover = [HID_USAGE_DIGITIZER_IN_RANGE, HID_USAGE_DIGITIZER_INVERT];
        assert!(pen.update(&hover));
        assert!(!pen.update(&hover));
        assert!(!pen.update(&[]));
        assert!(!pen.update(&[HID_USAGE_DIGITIZER_INVERT, HID_USAGE_DIGITIZER_ERASER]));
        assert!(!pen.update(&hover));
        assert!(!pen.update(&[HID_USAGE_DIGITIZER_BARREL_SWITCH]));
        assert!(pen.update(&hover));
    }
}
