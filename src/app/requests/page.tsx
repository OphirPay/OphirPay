"use client";
// SPDX-License-Identifier: MIT


import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { PaymentRequestModal } from "@/components/payments/PaymentRequestModal";
import { StatusBadge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import {
  type ApiError,
  apiFetchWithMeta,
  useApiMutation,
} from "@/hooks/useApiQuery";
import { useWallet } from "@/hooks/useMultiWallet";
import { usePageTitle } from "@/hooks/usePageTitle";
import { PAGE_TITLES } from "@/lib/page-titles";
import { generatePaymentLink } from "@/lib/payment-link";
import { formatAmount } from "@/lib/utils";

const DUE_DATE_LOCALE = "en-US";
const DUE_DATE_TIME_ZONE = "UTC";

function formatDueDate(date: string): string {
  return new Date(date).toLocaleDateString(DUE_DATE_LOCALE, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: DUE_DATE_TIME_ZONE,
  });
}

interface RequestData {
  id: string;
  amount: number;
  assetCode: string;
  assetIssuer?: string | null;
  status: string;
  description?: string;
  recipientAddress?: string;
  recipientEmail?: string;
  notificationEmail?: string | null;
  dueDate?: string | null;
  lastReminderAt?: string | null;
  transactionHash?: string;
  createdAt: string;
  updatedAt: string;
}

interface CreateRequestBody {
  amount: number;
  assetCode: string;
  description?: string;
  recipientAddress?: string;
  recipientEmail?: string;
  notificationEmail?: string;
  dueDate?: string;
}

export default function RequestsPage() {
  usePageTitle(PAGE_TITLES.REQUESTS);
  const toast = useToast();
  const { wallet } = useWallet();
  const [showCreate, setShowCreate] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<RequestData | null>(null);
  const [showQR, setShowQR] = useState(false);

  const [formAmount, setFormAmount] = useState("");
  const [formAsset, setFormAsset] = useState("XLM");
  const [formDescription, setFormDescription] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formNotificationEmail, setFormNotificationEmail] = useState("");
  const [formDueDate, setFormDueDate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const {
    data: requestsPages,
    isLoading: loading,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ["requests"],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (pageParam) params.set("cursor", pageParam);
      return apiFetchWithMeta<RequestData[]>(`/api/requests?${params.toString()}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.meta.hasMore && lastPage.meta.nextCursor
        ? lastPage.meta.nextCursor
        : undefined,
    refetchInterval: 60_000,
  });
  const requests = requestsPages?.pages.flatMap((page) => page.data ?? []) ?? [];

  const createMutation = useApiMutation<CreateRequestBody, RequestData>(
    "/api/requests",
    { invalidateKeys: [["requests"]] }
  );
  const reminderMutation = useApiMutation<{ id: string }, { sent: boolean }>(
    ({ id }) => `/api/requests/${encodeURIComponent(id)}/remind`,
    { invalidateKeys: [["requests"]] },
  );

  const handleCreate = async () => {
    setFormError(null);
    const amt = parseFloat(formAmount);
    if (!formAmount || isNaN(amt) || amt <= 0) {
      setFormError("Please enter a valid amount greater than 0.");
      return;
    }

    setSubmitting(true);
    try {
      await createMutation.mutateAsync({
        amount: amt,
        assetCode: formAsset,
        description: formDescription || undefined,
        recipientAddress: formAddress || wallet.publicKey || undefined,
        recipientEmail: formEmail || undefined,
        notificationEmail: formNotificationEmail || undefined,
        dueDate: formDueDate
          ? new Date(`${formDueDate}T23:59:59Z`).toISOString()
          : undefined,
      });
      setShowCreate(false);
      resetForm();
      toast.success("Request created", "Share the payment link with your payer.");
    } catch (err) {
      const apiErr = err as ApiError;
      setFormError(apiErr.message || "Failed to create request");
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setFormAmount("");
    setFormAsset("XLM");
    setFormDescription("");
    setFormAddress("");
    setFormEmail("");
    setFormNotificationEmail("");
    setFormDueDate("");
    setFormError(null);
  };

  const getPaymentLink = (req: RequestData): string => {
    const link = generatePaymentLink({
      destination: req.recipientAddress || wallet.publicKey || "",
      amount: req.amount.toString(),
      assetCode: req.assetCode,
      assetIssuer: req.assetIssuer ?? undefined,
      message: req.description,
    });
    const url = new URL(link);
    url.searchParams.set("requestId", req.id);
    return url.toString();
  };

  if (loading) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div>
          <div className="h-8 w-48 bg-gray-200 dark:bg-gray-800 rounded animate-pulse" />
          <div className="h-4 w-72 bg-gray-200 dark:bg-gray-800 rounded animate-pulse mt-2" />
        </div>
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 bg-gray-100 dark:bg-gray-800 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            Payment Requests
          </h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            {requests.length > 0
              ? `${requests.length} request${requests.length !== 1 ? "s" : ""}`
              : "Create and share payment request links with your payers"}
          </p>
        </div>
        {requests.length > 0 && (
          <Button onClick={() => setShowCreate(true)}>Create Request</Button>
        )}
      </div>

      {requests.length === 0 ? (
        <EmptyState
          icon={
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="w-8 h-8 text-gray-400"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m3.75 9v6m3-3H9m1.5-12H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          }
          title="No Payment Requests Yet"
          description="Generate payment request links to share with customers, donors, or DAO members. Recipients can pay with one click."
          actionLabel="Create Request"
          onAction={() => setShowCreate(true)}
        />
      ) : (
        <div className="space-y-3">
          {requests.map((req) => (
            <div
              key={req.id}
              className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-5 hover:border-gray-300 dark:hover:border-gray-700 transition-colors"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <span className="text-lg font-bold text-gray-900 dark:text-white">
                      {formatAmount(req.amount, req.assetCode)}
                    </span>
                    <StatusBadge status={req.status} />
                  </div>
                  {req.description && (
                    <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
                      {req.description}
                    </p>
                  )}
                  <div className="flex items-center gap-3 text-xs text-gray-400">
                    <span>
                      {new Date(req.createdAt).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                    {req.transactionHash && (
                      <span className="font-mono text-green-600 dark:text-green-400">
                        Paid
                      </span>
                    )}
                    {req.dueDate && (
                      <span>Due {formatDueDate(req.dueDate)}</span>
                    )}
                    {req.lastReminderAt && (
                      <span>
                        Reminder sent {new Date(req.lastReminderAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
                  <button type="button"
                    onClick={() => {
                      const link = getPaymentLink(req);
                      navigator.clipboard.writeText(link);
                      toast.success("Link copied", "Share this link with your payer.");
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium text-ophir-600 dark:text-ophir-400 hover:bg-ophir-50 dark:hover:bg-ophir-950/30 border border-ophir-200 dark:border-ophir-800 transition-colors"
                  >
                    Copy Link
                  </button>
                  <button type="button"
                    onClick={() => {
                      setSelectedRequest(req);
                      setShowQR(true);
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 border border-gray-200 dark:border-gray-700 transition-colors"
                  >
                    QR Code
                  </button>
                  {req.status === "PENDING" && req.recipientEmail && (
                    <button type="button"
                      onClick={async () => {
                        try {
                          await reminderMutation.mutateAsync({ id: req.id });
                          toast.success("Reminder sent", `Sent to ${req.recipientEmail}.`);
                        } catch (error) {
                          toast.error(
                            "Reminder not sent",
                            error instanceof Error ? error.message : "Please try again later.",
                          );
                        }
                      }}
                      disabled={reminderMutation.isPending}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 border border-gray-200 dark:border-gray-700 transition-colors disabled:opacity-50"
                    >
                      Remind
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
          {hasNextPage && (
            <div className="flex justify-center pt-2">
              <button type="button"
                onClick={() => fetchNextPage()}
                disabled={isFetchingNextPage}
                data-testid="load-more-requests"
                className="px-4 py-2 rounded-lg border border-gray-200 dark:border-gray-700 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
              >
                {isFetchingNextPage ? "Loading more..." : "Load more"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Create Modal */}
      <Modal
        open={showCreate}
        onClose={() => {
          setShowCreate(false);
          resetForm();
        }}
        title="Create Payment Request"
        description="Generate a shareable payment link for your payer."
        size="md"
        footer={
          <>
            <button type="button"
              onClick={() => {
                setShowCreate(false);
                resetForm();
              }}
              disabled={submitting}
              className="px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button type="button"
              onClick={handleCreate}
              disabled={submitting}
              className="px-4 py-2.5 rounded-lg bg-gradient-to-r from-ophir-600 to-stellar-dark text-white text-sm font-medium hover:from-ophir-700 hover:to-stellar transition-all disabled:opacity-50 flex items-center gap-2"
            >
              {submitting ? (
                <>
                  <svg
                    className="animate-spin h-4 w-4"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                  >
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Creating...
                </>
              ) : (
                "Create Request"
              )}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
              Amount ({formAsset})
            </label>
            <div className="relative">
              <input
                type="number"
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
                placeholder="0.00"
                step="0.0000001"
                min="0.0000001"
                className="w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent pr-16"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-400 font-medium">
                {formAsset}
              </span>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
              Description <span className="text-gray-400 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="e.g. Invoice #42 — Consulting services"
              className="w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
              Recipient Address <span className="text-gray-400 font-normal">(optional — uses your wallet by default)</span>
            </label>
            <input
              type="text"
              value={formAddress}
              onChange={(e) => setFormAddress(e.target.value)}
              placeholder={wallet.publicKey || "G..."}
              className="w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
              Payer email <span className="text-gray-400 font-normal">(optional, for reminders)</span>
            </label>
            <input
              type="email"
              value={formEmail}
              onChange={(e) => setFormEmail(e.target.value)}
              placeholder="payer@example.com"
              className="w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
              Status notification email <span className="text-gray-400 font-normal">(optional; defaults to your account email)</span>
            </label>
            <input
              type="email"
              value={formNotificationEmail}
              onChange={(e) => setFormNotificationEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
              Due date <span className="text-gray-400 font-normal">(optional)</span>
            </label>
            <input
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              value={formDueDate}
              onChange={(e) => setFormDueDate(e.target.value)}
              className="w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent"
            />
          </div>

          {formError && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
              <p className="text-sm text-red-600 dark:text-red-400">{formError}</p>
            </div>
          )}
        </div>
      </Modal>

      {/* SEP-7 QR + share link. The QR is generated locally (#1375); no
          recipient or amount data is sent to a third-party QR service. */}
      <PaymentRequestModal
        open={showQR && selectedRequest !== null}
        onClose={() => {
          setShowQR(false);
          setSelectedRequest(null);
        }}
        request={
          selectedRequest
            ? {
                id: selectedRequest.id,
                destination:
                  selectedRequest.recipientAddress || wallet.publicKey || "",
                amount: String(selectedRequest.amount),
                assetCode: selectedRequest.assetCode,
                assetIssuer: selectedRequest.assetIssuer ?? undefined,
                description: selectedRequest.description,
              }
            : null
        }
        paymentLink={
          selectedRequest ? getPaymentLink(selectedRequest) : undefined
        }
      />
    </div>
  );
}
