import {
  authorizeEmployeeTarget,
  dateOnly,
  leavePriority,
  validDate,
} from '../_shared/verificationRules.ts';
import type { DeviceIdentity } from '../_shared/verificationRules.ts';

const employee: DeviceIdentity = {
  employeeId: 'employee-id',
  employeeCode: 'EMP001',
  role: 'employee',
};

Deno.test('employees are restricted to their registered identity', () => {
  if (authorizeEmployeeTarget(employee, 'emp001') !== 'EMP001') {
    throw new Error('Self lookups should resolve to the registered employee code.');
  }

  let rejected = false;
  try {
    authorizeEmployeeTarget(employee, 'EMP002');
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error('An employee must not query another employee.');
});

Deno.test('admins can query a target employee', () => {
  const admin = { ...employee, role: 'superadmin' };
  if (authorizeEmployeeTarget(admin, ' EMP002 ') !== 'EMP002') {
    throw new Error('Admin target code should be trimmed and authorized.');
  }
});

Deno.test('dates must be real ISO calendar dates', () => {
  if (!validDate('2024-02-29') || validDate('2025-02-29') || validDate('2025-13-01')) {
    throw new Error('Date validation did not accept/reject the expected calendar dates.');
  }
});

Deno.test('approved leave types retain their existing priority order', () => {
  const priorities = [
    leavePriority('Other'),
    leavePriority('OD - Approved'),
    leavePriority('Sick Leave'),
    leavePriority('Casual Leave'),
    leavePriority('Earned Leave'),
    leavePriority('Approved Leave'),
  ];
  if (priorities.join(',') !== '6,5,4,3,2,1') {
    throw new Error('Leave-type priority changed.');
  }
});

Deno.test('date formatting preserves database calendar dates', () => {
  if (dateOnly('2025-04-03', 'fallback') !== '2025-04-03'
      || dateOnly(null, 'fallback') !== 'fallback') {
    throw new Error('Date formatting did not preserve the expected values.');
  }
});
