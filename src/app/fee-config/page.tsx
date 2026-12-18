"use client";
// SPDX-License-Identifier: MIT

import { useQueryClient } from "@tanstack/react-query";
import { useEffect,useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { useAdminSudo } from "@/hooks/useAdminSudo";
import { useWallet } from "@/hooks/useMultiWallet";
import { usePageTitle } from "@/hooks/usePageTitle";
import { setFeeCollector,setFeeConfig } from "@/lib/contract-advanced";
import {
  MAX_FEE_BPS,
  useFeeConfig,
  validateFeeBps,
  validateFeeConfig,
} from "@/lib/fee-config";
import { PAGE_TITLES } from "@/lib/page-titles";
import { authorizeAdminAction, SudoDeclinedError } from "@/lib/sudo-client";

interface TxStatus {
  type: "success" | "error";
  message: string;
  txHash?: string;
}

export default function FeeConfigPage() {
  usePageTitle(PAGE_TITLES.FEE_CONFIG);
  const toast = useToast();
  const { wallet } = useWallet();
  const queryClient = useQueryClient();
  // Sudo mode (issue #1389): fee-config changes require a wallet verification
  // newer than 15 minutes. The modal renders at the end of the page.
  const sudo = useAdminSudo();

  // State declarations - THESE WERE MISSING
  const [collector, setCollector] = useState<string | null>(null);
  const [showFeeModal, setShowFeeModal] = useState(false);
  const [showCollectorModal, setShowCollectorModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);

  const [formPaymentFee, setFormPaymentFee] = useState(10);
  const [formEscrowFee, setFormEscrowFee] = useState(5);
  const [formStreamFee, setFormStreamFee] = useState(2);
  const [formBatchBase, setFormBatchBase] = useState(0);
  const [formBatchPerItem, setFormBatchPerItem] = useState(0);
  const [formEnabled, setFormEnabled] = useState(true);
  const [formCollector, setFormCollector] = useState("");

  const { config, isLoading: loading } = useFeeConfig();

  // Initialize form values from config when loaded
  useEffect(() => {
    if (config) {
      setFormPaymentFee(config.payment_fee_bps);
      setFormEscrowFee(config.escrow_fee_bps);
      setFormStreamFee(config.stream_fee_bps);
      setFormBatchBase(config.batch_base_fee);
      setFormBatchPerItem(config.batch_per_item_fee);
      setFormEnabled(config.enabled);
    }
  }, [config]);

  const handleFeeSubmit = async () => {
    if (!wallet.publicKey) { 
      toast.error("Connect your wallet first"); 
      return; 
    }
    
    // Validate fees before submission
    const validation = validateFeeConfig(formPaymentFee, formEscrowFee, formStreamFee);
    if (!validation.isValid) {
      setValidationErrors(validation.errors);
      toast.error(validation.errors[0]);
      return;
    }
    
    setValidationErrors([]);
    setSubmitting(true);
    setTxStatus(null);    try {
      // Sudo step-up: authorize server-side (re-signing the wallet challenge
      // if the session verification is stale) before the on-chain write.
      await authorizeAdminAction(
        "/api/fee-config",
        {
          action: "set_fee_config",
          paymentFeeBps: formPaymentFee,
          escrowFeeBps: formEscrowFee,
          streamFeeBps: formStreamFee,
          batchBaseFee: formBatchBase,
          batchPerItemFee: formBatchPerItem,
          enabled: formEnabled,
        },
        { signMessage: sudo.signMessage, requestReauth: sudo.requestReauth },
      );

      const result = await setFeeConfig(
        wallet.publicKey,
        formPaymentFee, 
        formEscrowFee, 
        formStreamFee,
        formBatchBase,
        formBatchPerItem,
        formEnabled,
      );
      
      if (result.success) {
        setTxStatus({
          type: "success",
          message: "Fee configuration saved on-chain",
          txHash: result.txHash,
        });
        toast.success("Fee configuration saved on-chain", result.txHash ? `Tx: ${result.txHash.slice(0, 12)}...` : undefined);
        setShowFeeModal(false);
        queryClient.invalidateQueries({ queryKey: ["fee-config"] });
      } else {
        setTxStatus({
          type: "error",
          message: result.error || "Failed to update fee config",
        });
        toast.error(result.error || "Failed to update fee config");
      }
    } catch (error) {
      const errorMsg =
        error instanceof SudoDeclinedError
          ? "Re-authentication cancelled — fees were not changed."
          : error instanceof Error
            ? error.message
            : "Network error";
      setTxStatus({
        type: "error",
        message: errorMsg,
      });
      toast.error(errorMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCollectorSubmit = async () => {
    if (!wallet.publicKey) { 
      toast.error("Connect your wallet first"); 
      return; 
    }
    
    if (!formCollector || formCollector.length < 10) {
      toast.error("Please enter a valid collector address");
      return;
    }
    
    setSubmitting(true);
    setTxStatus(null);
    
    try {
      await authorizeAdminAction(
        "/api/fee-config",
        { action: "set_fee_collector", collector: formCollector },
        { signMessage: sudo.signMessage, requestReauth: sudo.requestReauth },
      );

      const result = await setFeeCollector(wallet.publicKey, formCollector);
      if (result.success) {
        setTxStatus({
          type: "success",
          message: "Fee collector updated on-chain",
          txHash: result.txHash,
        });
        toast.success("Fee collector updated on-chain", result.txHash ? `Tx: ${result.txHash.slice(0, 12)}...` : undefined);
        setShowCollectorModal(false);
        setCollector(formCollector);
      } else {
        setTxStatus({
          type: "error",
          message: result.error || "Failed to update collector",
        });
        toast.error(result.error || "Failed to update collector");
      }
    } catch (error) {
      const errorMsg =
        error instanceof SudoDeclinedError
          ? "Re-authentication cancelled — the collector was not changed."
          : error instanceof Error
            ? error.message
            : "Network error";
      setTxStatus({
        type: "error",
        message: errorMsg,
      });
      toast.error(errorMsg);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="animate-fade-in space-y-6" data-testid="loading-skeleton">
        <div className="h-8 w-48 bg-gray-200 dark:bg-gray-700 rounded animate-pulse" />
        <div className="h-40 bg-gray-100 dark:bg-gray-800 rounded animate-pulse" />
      </div>
    );
  }

  const bpsToPercent = (bps: number) => (bps / 100).toFixed(2);

  return (
    <div className="space-y-6 animate-fade-in">
      {!wallet.connected && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg p-4 flex items-center gap-3 animate-fade-in">
          <span className="text-amber-500 text-lg">⚠️</span>
          <div>
            <p className="text-sm font-medium text-amber-800 dark:text-amber-200">Wallet not connected</p>
            <p className="text-xs text-amber-600 dark:text-amber-400">
              Connect your wallet to update fee configuration on-chain.
            </p>
          </div>
        </div>
      )}

      {/* Transaction Status */}
      {txStatus && (
        <div 
          className={`rounded-lg p-4 border ${
            txStatus.type === "success" 
              ? "bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-700" 
              : "bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700"
          }`}
          role="alert"
        >
          <div className="flex items-start gap-2">
            <span className="text-lg">{txStatus.type === "success" ? "✅" : "❌"}</span>
            <div className="flex-1">
              <p className="text-sm font-medium text-gray-900 dark:text-white">{txStatus.message}</p>
              {txStatus.txHash && (
                <p className="text-xs mt-1 font-mono break-all text-gray-600 dark:text-gray-400">
                  Tx: {txStatus.txHash}
                </p>
              )}
            </div>
            <button type="button"
              onClick={() => setTxStatus(null)}
              className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              aria-label="Dismiss transaction status"
            >
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Fee Configuration</h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            Set protocol fees for payments, escrows, streams, and batches
          </p>
        </div>
        <div className="flex gap-2">
          <Button 
            onClick={() => setShowFeeModal(true)} 
            variant="primary"
            aria-label="Edit Fees"
          >
            ⚙ Edit Fees
          </Button>
          <Button 
            onClick={() => setShowCollectorModal(true)} 
            variant="secondary"
            aria-label="Set Collector"
          >
            💰 Set Collector
          </Button>
        </div>
      </div>

      {/* Current Config */}
      {!config ? (
        <EmptyState
          icon={
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-8 h-8 text-gray-400">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          }
          title="No Fee Config Set"
          description="Configure your protocol fee structure on-chain."
          actionLabel="Set Fees"
          onAction={() => setShowFeeModal(true)}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card padding="md" className="hover:shadow-md transition-shadow">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Payment Fee</p>
            <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1">{bpsToPercent(config.payment_fee_bps)}%</p>
            <p className="text-xs text-gray-400 mt-1">{config.payment_fee_bps} bps</p>
          </Card>
          <Card padding="md" className="hover:shadow-md transition-shadow">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Escrow Fee</p>
            <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1">{bpsToPercent(config.escrow_fee_bps)}%</p>
            <p className="text-xs text-gray-400 mt-1">{config.escrow_fee_bps} bps</p>
          </Card>
          <Card padding="md" className="hover:shadow-md transition-shadow">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Stream Fee</p>
            <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1">{bpsToPercent(config.stream_fee_bps)}%</p>
            <p className="text-xs text-gray-400 mt-1">{config.stream_fee_bps} bps</p>
          </Card>
          <Card padding="md" className="hover:shadow-md transition-shadow">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Batch Base</p>
            <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1">{Number(config.batch_base_fee) / 10_000_000} XLM</p>
          </Card>
          <Card padding="md" className="hover:shadow-md transition-shadow">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Per-Item Fee</p>
            <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1">{Number(config.batch_per_item_fee) / 10_000_000} XLM</p>
          </Card>
          <Card padding="md" className="hover:shadow-md transition-shadow">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Status</p>
            <div className="mt-1">
              <Badge variant={config.enabled ? "success" : "warning"}>
                {config.enabled ? "Active" : "Disabled"}
              </Badge>
            </div>
          </Card>
        </div>
      )}

      {/* Collector Address */}
      {collector && (
        <Card padding="md">
          <p className="text-xs text-gray-500 uppercase tracking-wide">Fee Collector</p>
          <code className="text-sm font-mono text-gray-700 dark:text-gray-300 block mt-1 truncate">{collector}</code>
        </Card>
      )}

      {/* Edit Fees Modal */}
      <Modal
        open={showFeeModal}
        onClose={() => {
          setShowFeeModal(false);
          setValidationErrors([]);
        }}
        title="Configure Protocol Fees"
        description={`Owner only. Fees capped at 10% (${MAX_FEE_BPS} bps).`}
      >
        <div className="space-y-4">
          {validationErrors.length > 0 && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg p-3">
              <ul className="list-disc list-inside text-sm text-red-600 dark:text-red-400">
                {validationErrors.map((error, index) => (
                  <li key={index}>{error}</li>
                ))}
              </ul>
            </div>
          )}
          
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Payment Fee (bps)
              </label>
              <input 
                type="number" 
                min={0} 
                max={MAX_FEE_BPS} 
                value={formPaymentFee}
                onChange={(e) => setFormPaymentFee(Number(e.target.value))}
                className={`w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-700 ${
                  !validateFeeBps(formPaymentFee) ? "border-red-500" : ""
                }`} 
                aria-label="Payment Fee (bps)"
              />
              <span className="text-xs text-gray-400">{bpsToPercent(formPaymentFee)}%</span>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Escrow Fee (bps)
              </label>
              <input 
                type="number" 
                min={0} 
                max={MAX_FEE_BPS} 
                value={formEscrowFee}
                onChange={(e) => setFormEscrowFee(Number(e.target.value))}
                className={`w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-700 ${
                  !validateFeeBps(formEscrowFee) ? "border-red-500" : ""
                }`} 
                aria-label="Escrow Fee (bps)"
              />
              <span className="text-xs text-gray-400">{bpsToPercent(formEscrowFee)}%</span>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Stream Fee (bps)
              </label>
              <input 
                type="number" 
                min={0} 
                max={MAX_FEE_BPS} 
                value={formStreamFee}
                onChange={(e) => setFormStreamFee(Number(e.target.value))}
                className={`w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-700 ${
                  !validateFeeBps(formStreamFee) ? "border-red-500" : ""
                }`} 
                aria-label="Stream Fee (bps)"
              />
              <span className="text-xs text-gray-400">{bpsToPercent(formStreamFee)}%</span>
            </div>
          </div>
          
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Batch Base Fee (stroops)
              </label>
              <input 
                type="number" 
                min={0} 
                value={formBatchBase}
                onChange={(e) => setFormBatchBase(Number(e.target.value))}
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-700" 
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Per-Item Fee (stroops)
              </label>
              <input 
                type="number" 
                min={0} 
                value={formBatchPerItem}
                onChange={(e) => setFormBatchPerItem(Number(e.target.value))}
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-700" 
              />
            </div>
          </div>
          
          <label className="flex items-center gap-2">
            <input 
              type="checkbox" 
              checked={formEnabled} 
              onChange={(e) => setFormEnabled(e.target.checked)} 
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">Enable fee collection</span>
          </label>
          
          <Button 
            onClick={handleFeeSubmit} 
            loading={submitting} 
            className="w-full"
            disabled={!validateFeeBps(formPaymentFee) || !validateFeeBps(formEscrowFee) || !validateFeeBps(formStreamFee)}
          >
            Save Fee Configuration
          </Button>
        </div>
      </Modal>

      {/* Set Collector Modal */}
      <Modal
        open={showCollectorModal}
        onClose={() => setShowCollectorModal(false)}
        title="Set Fee Collector"
        description="Address that receives collected protocol fees. Owner only."
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Collector Address
            </label>
            <input 
              value={formCollector}
              onChange={(e) => setFormCollector(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-700 font-mono text-xs"
              placeholder="GABC..." 
              aria-label="Collector Address"
            />
          </div>
          <Button 
            onClick={handleCollectorSubmit} 
            loading={submitting} 
            className="w-full"
            disabled={!formCollector || formCollector.length < 10}
          >
            Set Fee Collector
          </Button>
        </div>
      </Modal>

      {/* Sudo-mode re-authentication prompt (issue #1389) */}
      {sudo.modal}
    </div>
  );
}