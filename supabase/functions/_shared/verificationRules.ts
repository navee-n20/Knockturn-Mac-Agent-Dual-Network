export interface DeviceIdentity {
  employeeId: string;
  employeeCode: string;
  role: string;
}

export class AuthorizationError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export function authorizeEmployeeTarget(identity: DeviceIdentity, requestedEmployeeCode: unknown) {
  if (requestedEmployeeCode === undefined || requestedEmployeeCode === null || requestedEmployeeCode === '') {
    return identity.employeeCode;
  }

  if (typeof requestedEmployeeCode !== 'string' || requestedEmployeeCode.length > 100) {
    throw new AuthorizationError('Invalid employee code.', 400);
  }

  const requested = requestedEmployeeCode.trim().toUpperCase();
  if (!requested) {
    throw new AuthorizationError('Invalid employee code.', 400);
  }

  if (requested === identity.employeeCode.trim().toUpperCase()) return identity.employeeCode;
  if (!['admin', 'superadmin'].includes(identity.role.toLowerCase())) {
    throw new AuthorizationError('This device is not authorized to verify another employee.', 403);
  }

  return requestedEmployeeCode.trim();
}

export function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function leavePriority(leaveType: string) {
  const normalized = leaveType.toLowerCase();
  if (normalized.includes('approved leave')) return 1;
  if (normalized.includes('earned leave') || normalized.includes('el')) return 2;
  if (normalized.includes('casual leave') || normalized.includes('cl')) return 3;
  if (normalized.includes('sick leave') || normalized.includes('sl')) return 4;
  if (normalized.includes('od') || normalized.includes('on duty')) return 5;
  return 6;
}

export function dateOnly(value: string | null | undefined, fallback: string) {
  return value ? new Date(value).toISOString().slice(0, 10) : fallback;
}
