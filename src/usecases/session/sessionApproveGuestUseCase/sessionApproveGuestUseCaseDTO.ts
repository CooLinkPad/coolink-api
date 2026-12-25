export interface SessionApproveGuestUseCaseDTO {
  sessionId: string;
  hostToken: string;
  guestClientId: string;
  decision: 'approve' | 'reject';
  reason?: string;
}
