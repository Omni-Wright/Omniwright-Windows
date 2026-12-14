use crate::core::errors::{AppError, Result};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::{JobObjects::*, Threading::*},
};
pub struct ProcessJob(HANDLE);
unsafe impl Send for ProcessJob {}
impl ProcessJob {
    pub fn assign(pid: u32) -> Result<Self> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(AppError::new(
                    "PROCESS_ISOLATION",
                    "Could not create a Windows process job.",
                ));
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            ) == 0
            {
                CloseHandle(job);
                return Err(AppError::new(
                    "PROCESS_ISOLATION",
                    "Could not configure child-process cleanup.",
                ));
            }
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false as i32, pid);
            if process.is_null() {
                CloseHandle(job);
                return Err(AppError::new(
                    "PROCESS_ISOLATION",
                    "Could not attach the provider to a cleanup job.",
                ));
            }
            let assigned = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            if assigned == 0 {
                CloseHandle(job);
                return Err(AppError::new(
                    "PROCESS_ISOLATION",
                    "The provider could not be isolated in a Windows cleanup job.",
                ));
            }
            Ok(Self(job))
        }
    }
}
impl Drop for ProcessJob {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
