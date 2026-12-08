export type WmsUserRole = "superuser" | "operator";

export type WmsUser = {
  id: number;
  username: string;
  displayName: string;
  role: WmsUserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AuthSession = {
  token: string;
  user: WmsUser;
  expiresAt: number;
};

export type LoginResult = {
  token: string;
  expiresAt: number;
  user: WmsUser;
};

export type CreateUserInput = {
  username: string;
  password: string;
  displayName: string;
  role: WmsUserRole;
};

export type UpdateUserInput = {
  userId: number;
  displayName?: string;
  role?: WmsUserRole;
  isActive?: boolean;
  password?: string;
};

export type DataPurgeDomain =
  | "erp_staging"
  | "outbound_operations"
  | "inbound_operations"
  | "transfer_operations"
  | "stocktake_operations"
  | "integration_logs"
  | "analytics_snapshots";

export type DataPurgeResult = {
  domains: DataPurgeDomain[];
  deletedRows: Record<string, number>;
};
