import { BrowserWindow, Notification } from 'electron';
import { resetSupabaseClient, supabase } from '../src/lib/supabase.js';

let enforcerInterval: NodeJS.Timeout | null = null;
let currentEmployee: any = null;
let currentEmployeeCode: string | null = null;
let currentMainWindow: BrowserWindow | null = null;
let lockSubscription: any = null;
let enforcerGeneration = 0;
let lastTimesheetWarningDate = '';
let appSettings: Record<string, string> = {
  timesheet_check_time: '11:00',
  timesheet_warning_time: '11:30',
  timesheet_lock_time: '12:30',
  enable_lock_screen_enforcement: 'true'
};

export type ComplianceFunctionName = 'timesheet-verify' | 'lms-verify';
type ComplianceApiClient = (
  functionName: ComplianceFunctionName,
  body: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

let complianceApiClient: ComplianceApiClient | null = null;

export function setComplianceApiClient(client: ComplianceApiClient) {
  complianceApiClient = client;
}

function requestCompliance(
  functionName: ComplianceFunctionName,
  body: Record<string, unknown>,
) {
  if (!complianceApiClient) {
    throw new Error('The compliance verification service is not initialized.');
  }
  return complianceApiClient(functionName, body);
}

type LeaveVerificationResult = {
  isOnLeave: boolean;
  verificationAvailable: boolean;
  reason: string | null;
  leaveType: string | null;
  startDate: string | null;
  endDate: string | null;
};

function isLeaveVerificationResult(result: Record<string, unknown>): result is Record<string, unknown> & LeaveVerificationResult {
  const isNullableString = (value: unknown) => value === null || typeof value === 'string';
  return typeof result.isOnLeave === 'boolean'
    && typeof result.verificationAvailable === 'boolean'
    && isNullableString(result.reason)
    && isNullableString(result.leaveType)
    && isNullableString(result.startDate)
    && isNullableString(result.endDate);
}

export async function fetchAppSettings() {
  try {
    const { data, error } = await supabase.from('app_settings').select('*');
    if (!error && data) {
      data.forEach((row: any) => {
        appSettings[row.setting_key] = row.setting_value;
      });
    }
  } catch (err) {
    console.error('[TimesheetEnforcer] Error fetching app settings:', err);
  }
}

function getIndiaDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const dateParts = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
}

function getIndiaMinutes(date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const timeParts = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return Number(timeParts.hour) * 60 + Number(timeParts.minute);
}

function shiftDate(dateStr: string, days: number): string {
  const date = new Date(`${dateStr}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function getWeekday(dateStr: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' })
    .format(new Date(`${dateStr}T12:00:00.000Z`));
}

export function getPreviousWorkingDate(): string | null {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const dateParts = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const todayDate = new Date(Date.UTC(Number(dateParts.year), Number(dateParts.month) - 1, Number(dateParts.day)));
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(now);
  if (weekday === 'Sun') return null;
  todayDate.setUTCDate(todayDate.getUTCDate() - (weekday === 'Mon' ? 2 : 1));
  return todayDate.toISOString().slice(0, 10);
}

async function getPreviousNonLeaveWorkingDate(empCode: string, todayDate: string): Promise<string | null> {
  let date = shiftDate(todayDate, -1);

  for (let attempts = 0; attempts < 370; attempts++) {
    if (getWeekday(date) === 'Sun') {
      date = shiftDate(date, -1);
      continue;
    }

    const leaveStatus = await checkLeaveStatus(empCode, date);
    if (!leaveStatus.verificationAvailable) return null;
    if (!leaveStatus.isOnLeave) return date;

    const leaveStartDate = leaveStatus.startDate?.slice(0, 10);
    date = shiftDate(leaveStartDate && leaveStartDate < date ? leaveStartDate : date, -1);
  }

  return null;
}

export async function checkLeaveStatus(empCode: string, dateStr: string): Promise<{
  isOnLeave: boolean;
  verificationAvailable: boolean;
  reason: string | null;
  leaveType: string | null;
  startDate: string | null;
  endDate: string | null;
}> {
  try {
    const result = await requestCompliance('lms-verify', {
      date: dateStr,
      employee_code: empCode,
    });
    if (!isLeaveVerificationResult(result)) {
      throw new Error('The LMS verification response is invalid.');
    }
    return result;
  } catch {
    console.error('[TimesheetEnforcer] LMS leave or permission verification failed.');
    return { isOnLeave: false, verificationAvailable: false, reason: null, leaveType: null, startDate: null, endDate: null };
  }
}

export async function checkTimesheetSubmitted(empCode: string, dateStr: string): Promise<boolean> {
  try {
    const result = await requestCompliance('timesheet-verify', {
      operation: 'check-submitted',
      employee_code: empCode,
      date: dateStr,
    });
    if (typeof result?.submitted !== 'boolean') {
      throw new Error('The Timesheet verification response is invalid.');
    }
    return result.submitted;
  } catch {
    console.error('[TimesheetEnforcer] Secure Timesheet verification failed.');
    return true; // assume submitted on error to avoid false positives
  }
}

export async function getManualOverrideState(empId: string, todayDateStr: string): Promise<'LOCKED' | 'UNLOCKED_TODAY' | 'NONE' | 'ERROR'> {
  try {
    const { data, error } = await supabase
      .from('timesheet_lock_logs')
      .select('event_type, created_at')
      .eq('employee_id', empId)
      .in('event_type', ['MANUAL_LOCK', 'MANUAL_UNLOCK'])
      .order('created_at', { ascending: false })
      .limit(1);

    if (error) {
      console.error('[TimesheetEnforcer] Error checking manual override:', error);
      return 'ERROR';
    }

    if (data && data.length > 0) {
      const latestEvent = data[0];
      const eventTime = new Date(latestEvent.created_at).getTime();
      const now = Date.now();
      
      if (latestEvent.event_type === 'MANUAL_LOCK') {
        return 'LOCKED';
      }
      // Admin unlock is a same-day override; a later manual lock remains effective
      // until another admin unlock event is recorded.
      if (latestEvent.event_type === 'MANUAL_UNLOCK' && now - eventTime < 18 * 60 * 60 * 1000) {
        return 'UNLOCKED_TODAY';
      }
    }
    return 'NONE';
  } catch (err) {
    console.error('[TimesheetEnforcer] Unexpected manual override check failure:', err);
    return 'ERROR';
  }
}

export async function verifyManualLockForEmployee(employeeCode: string): Promise<{
  verified: boolean;
  locked: boolean;
  adminUnlocked: boolean;
}> {
  try {
    const { data: employee, error } = await supabase
      .from('employees')
      .select('id')
      .eq('employee_code', employeeCode)
      .maybeSingle();

    if (error || !employee?.id) {
      console.error('[TimesheetEnforcer] Unable to resolve employee for manual-lock check:', error);
      return { verified: false, locked: false, adminUnlocked: false };
    }

    const state = await getManualOverrideState(employee.id, new Date().toISOString().slice(0, 10));
    if (state === 'ERROR') return { verified: false, locked: false, adminUnlocked: false };
    return {
      verified: true,
      locked: state === 'LOCKED',
      adminUnlocked: state === 'UNLOCKED_TODAY',
    };
  } catch (error) {
    console.error('[TimesheetEnforcer] Manual-lock verification failed:', error);
    return { verified: false, locked: false, adminUnlocked: false };
  }
}

export async function getComplianceDetails(empCode: string, empId: string, dateStr: string): Promise<any> {
  let emp: any = null;
  // Try by empId first (most reliable), then fallback to empCode
  if (empId) {
    const { data } = await supabase.from('employees').select('id, employee_name, employee_code').eq('id', empId).maybeSingle();
    emp = data;
  }
  if (!emp && empCode) {
    const { data } = await supabase.from('employees').select('id, employee_name, employee_code').eq('employee_code', empCode).maybeSingle();
    emp = data;
  }
  if (!emp) return { error: 'Employee not found', employeeCode: empCode, employeeId: empId };

  // Use the resolved employee_code from DB (most reliable)
  const resolvedCode = emp.employee_code || empCode;

  const isSubmitted = await checkTimesheetSubmitted(resolvedCode, dateStr);
  const leaveStatus = await checkLeaveStatus(resolvedCode, dateStr);
  const todayDate = new Date().toISOString().slice(0, 10);
  const manualOverride = await getManualOverrideState(emp.id, todayDate);

  // Get lock/warning logs for this date
  const { data: logs } = await supabase
    .from('timesheet_lock_logs')
    .select('event_type, created_at')
    .eq('employee_id', emp.id)
    .gte('created_at', dateStr + 'T00:00:00Z')
    .lte('created_at', dateStr + 'T23:59:59Z')
    .order('created_at', { ascending: false });

  let lastWarningTime = null;
  let lastLockTime = null;

  if (logs) {
    const warning = logs.find(l => l.event_type === 'WARNING');
    if (warning) lastWarningTime = new Date(warning.created_at).toLocaleTimeString();
    const lock = logs.find(l => l.event_type === 'LOCKED');
    if (lock) lastLockTime = new Date(lock.created_at).toLocaleTimeString();
  }

  return {
    employeeName: emp.employee_name || 'Unknown',
    employeeCode: resolvedCode || '-',
    dateChecked: dateStr,
    timesheetSubmitted: isSubmitted,
    leaveStatus: leaveStatus.isOnLeave ? 'Approved' : 'Not Approved',
    leaveType: leaveStatus.leaveType || '-',
    startDate: leaveStatus.startDate || '-',
    endDate: leaveStatus.endDate || '-',
    exemptionReason: leaveStatus.reason || '-',
    warningStatus: lastWarningTime ? 'Warned' : 'None',
    lockStatus: lastLockTime ? 'Locked' : 'None',
    lastWarningTime: lastWarningTime || '-',
    lastLockTime: lastLockTime || '-',
    manualLockStatus: manualOverride === 'LOCKED' ? 'Active' : 'None',
    manualUnlockStatus: manualOverride === 'UNLOCKED_TODAY' ? 'Active' : 'None',
  };
}

export async function startTimesheetEnforcer(empCode: string, mainWindow: BrowserWindow | null) {
  const generation = ++enforcerGeneration;
  currentEmployeeCode = empCode;
  currentMainWindow = mainWindow;
  console.log('[TimesheetEnforcer] Starting enforcer for employee code:', empCode);
  lastTimesheetWarningDate = '';
  if (enforcerInterval) clearInterval(enforcerInterval);
  if (lockSubscription) {
    supabase.removeChannel(lockSubscription);
    lockSubscription = null;
  }

  // Fetch full employee object
  const { data, error } = await supabase.from('employees').select('*').eq('employee_code', empCode).maybeSingle();
  if (generation !== enforcerGeneration) return;
  if (error || !data) {
    console.error('[TimesheetEnforcer] Could not fetch employee for', empCode, 'error:', error);
    return;
  }
  currentEmployee = data;

  // Immediately fetch settings
  await fetchAppSettings();
  if (generation !== enforcerGeneration) return;

  const evaluateRules = async () => {
    if (generation !== enforcerGeneration || !currentEmployee) return;
    if (currentEmployee.role === 'admin' || currentEmployee.role === 'superadmin') return; // Admin bypass
    if (currentEmployee.timesheet_exempt) return; // Exempt bypass
    if (appSettings['enable_lock_screen_enforcement'] !== 'true') return; // Globally disabled

    const todayDate = getIndiaDate();
    const manualOverride = await getManualOverrideState(currentEmployee.id, todayDate);
    if (generation !== enforcerGeneration) return;
    console.log('[TimesheetEnforcer] Manual override check completed:', manualOverride);
    if (manualOverride === 'ERROR') {
      console.warn('[TimesheetEnforcer] Could not verify manual override; continuing with timesheet deadline rules only');
    }
    if (manualOverride === 'LOCKED') {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-lock', { date: todayDate, manual: true });
      }
      return; // A manual admin lock overrides Sunday/leave bypasses
    }
    if (manualOverride === 'UNLOCKED_TODAY') {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-unlock');
      }
      return; // Manually unlocked today
    }

    if (getWeekday(todayDate) === 'Sun') {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-unlock');
      }
      return; // Sunday bypass
    }

    const todayLeaveStatus = await checkLeaveStatus(currentEmployee.employee_code, todayDate);
    if (generation !== enforcerGeneration) return;
    if (!todayLeaveStatus.verificationAvailable) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('timesheet-unlock');
      return;
    }
    if (todayLeaveStatus.isOnLeave) {
      console.log('[TimesheetEnforcer] Current-day leave bypass applied.');
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-unlock');
      }
      return; // Do not enforce a timesheet lock on an approved leave/holiday
    }

    const prevDate = await getPreviousNonLeaveWorkingDate(currentEmployee.employee_code, todayDate);
    if (generation !== enforcerGeneration) return;
    if (!prevDate) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-unlock');
      }
      return;
    }

    const isSubmitted = await checkTimesheetSubmitted(currentEmployee.employee_code, prevDate);
    if (generation !== enforcerGeneration) return;
    console.log('[TimesheetEnforcer] Previous-workday submission check completed:', isSubmitted);
    if (isSubmitted) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-status', { submitted: true, date: prevDate });
        mainWindow.webContents.send('timesheet-unlock'); // Just in case it's locked
      }
      return; // Already submitted
    }
    // Parse times
    const currentMins = getIndiaMinutes();

    const checkTimeParts = appSettings['timesheet_check_time'].split(':');
    const checkMins = parseInt(checkTimeParts[0]) * 60 + parseInt(checkTimeParts[1]);

    const warnTimeParts = appSettings['timesheet_warning_time'].split(':');
    const warnMins = parseInt(warnTimeParts[0]) * 60 + parseInt(warnTimeParts[1]);

    const lockTimeParts = appSettings['timesheet_lock_time'].split(':');
    const lockMins = parseInt(lockTimeParts[0]) * 60 + parseInt(lockTimeParts[1]);

    if (currentMins >= lockMins) {
      // TRIGGER LOCK
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-lock', { date: prevDate });
      }
    } else if (currentMins >= warnMins) {
      // Warn once per previous-workday, even though rules are evaluated every minute.
      if (lastTimesheetWarningDate !== prevDate && mainWindow && !mainWindow.isDestroyed()) {
        lastTimesheetWarningDate = prevDate;
        mainWindow.webContents.send('timesheet-warning', {
          date: prevDate,
          lockTime: appSettings['timesheet_lock_time'],
        });
      }
    } else if (currentMins >= checkMins) {
      // Initial Check - Maybe send a status or a native notification
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('timesheet-status', { submitted: false, date: prevDate });
      }
    }
  };

  // Run once immediately (useful for persistence on restart)
  evaluateRules();

  // Run every minute
  enforcerInterval = setInterval(() => {
    if (generation !== enforcerGeneration) return;
    fetchAppSettings(); // refreshing settings periodically
    evaluateRules();
  }, 60000);

  // Setup Realtime Subscription for immediate Manual Lock / Unlock
  lockSubscription = supabase
    .channel('timesheet_lock_logs_changes')
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'timesheet_lock_logs', filter: `employee_id=eq.${currentEmployee.id}` },
      (payload) => {
        const newLog = payload.new;
        if (!newLog) return;
        console.log('[TimesheetEnforcer] Realtime lock event received:', { eventType: newLog.event_type });
        
        const prevDate = getPreviousWorkingDate();
        if (!prevDate) return;

        if (newLog.event_type === 'MANUAL_LOCK') {
          if (mainWindow && !mainWindow.isDestroyed()) {
             // Display warning message immediately
             mainWindow.webContents.send('timesheet-warning', { date: prevDate, manual: true });
             // Then show lock screen after a brief delay
             setTimeout(() => {
               if (mainWindow && !mainWindow.isDestroyed()) {
                 mainWindow.webContents.send('timesheet-lock', { date: prevDate, manual: true });
               }
             }, 5000); // 5 seconds
          }
        } else if (newLog.event_type === 'MANUAL_UNLOCK') {
          if (mainWindow && !mainWindow.isDestroyed()) {
             mainWindow.webContents.send('timesheet-unlock');
          }
        }
      }
    )
    .subscribe();
}

export async function reconnectTimesheetSupabase() {
  const employeeCode = currentEmployeeCode;
  const mainWindow = currentMainWindow;
  const previousSubscription = lockSubscription;

  if (enforcerInterval) clearInterval(enforcerInterval);
  enforcerInterval = null;
  enforcerGeneration++;
  currentEmployee = null;
  currentEmployeeCode = null;
  currentMainWindow = null;
  lockSubscription = null;

  if (previousSubscription) {
    try {
      await supabase.removeChannel(previousSubscription);
    } catch {
      console.warn('[TimesheetEnforcer] Previous Realtime channel did not close cleanly.');
    }
  }

  resetSupabaseClient();

  if (employeeCode && mainWindow && !mainWindow.isDestroyed()) {
    await startTimesheetEnforcer(employeeCode, mainWindow);
  }
}

export function stopTimesheetEnforcer() {
  if (enforcerInterval) clearInterval(enforcerInterval);
  enforcerInterval = null;
  enforcerGeneration++;
  if (lockSubscription) {
    supabase.removeChannel(lockSubscription);
    lockSubscription = null;
  }
  currentEmployee = null;
  currentEmployeeCode = null;
  currentMainWindow = null;
}
