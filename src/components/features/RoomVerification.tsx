import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import QRCode from 'qrcode';
import { useEphemeralStore, type PixPayment } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { compressImage } from '../../utils/compressImage';
import { Shield, Camera, CheckCircle, ChevronLeft, Loader2, Copy, QrCode, Receipt, Clock, ArrowRight } from 'lucide-react';
import { brl, formatPromoDate } from '../../utils/plans';

type IntroPlans = { promoActive: boolean; promoUntil: string; plans: Array<{ key: string; label: string; price: string; activePrice: string }> };

interface RoomVerificationProps {
  onBack: () => void;
  roomId: string;
}

const PIX_ERRORS: Record<string, string> = {
  pix_not_configured: 'O pagamento via Pix ainda não está disponível. Tente novamente mais tarde.',
  forbidden: 'Somente o criador da sala pode verificá-la.',
  room_not_found: 'Sala não encontrada.',
  no_plan: 'Esta sala não tem tempo de vida definido. Crie uma nova sala fixa.',
  offline: 'Sem conexão com o servidor. Tente novamente.',
  timeout: 'O servidor não respondeu a tempo. Tente novamente.',
};

// Tela informativa antes da verificação: tabela de preços (normal e promocional) por tempo de sala.
const VerificationIntro: React.FC<{ roomName: string; planKey?: string; onContinue: () => void; onBack: () => void }> = ({ roomName, planKey, onContinue, onBack }) => {
  const getPricing = useEphemeralStore(s => s.getPricing);
  const [plans, setPlans] = useState<IntroPlans | null>(null);
  useEffect(() => {
    let cancelled = false;
    getPricing().then(res => {
      if (cancelled || !res.ok) return;
      const active = (cents: number, promo: number) => (res.promoActive ? promo : cents);
      setPlans({
        promoActive: res.promoActive,
        promoUntil: `${res.promoUntil}T12:00:00-03:00`,
        plans: res.tiers.map(t => ({
          key: t.key,
          label: t.label,
          price: (t.priceCents / 100).toFixed(2),
          activePrice: (active(t.priceCents, t.promoCents) / 100).toFixed(2),
        })),
      });
    });
    return () => { cancelled = true; };
  }, [getPricing]);
  return (
    <div className="verification-screen animate-fade-in ph-theme">
      <header className="verification-header">
        <button className="back-btn" onClick={onBack} aria-label="Voltar"><ChevronLeft size={24} /></button>
        <div className="header-text">
          <h1 className="intro-title">Verificar sala</h1>
          <p className="subtitle">Sala: <strong>{roomName}</strong></p>
        </div>
      </header>

      <div className="verification-body">
        <div className="intro-hero">
          <Clock size={26} />
          <div>
            <h2>Tempo de vida da sala</h2>
            <p>Cada tempo tem um valor. O Pix sai com o valor do tempo escolhido na criação da sala.</p>
          </div>
        </div>

        {plans?.promoActive && (
          <div className="intro-promo">
            Promoção de lançamento: valores reduzidos até <strong>{formatPromoDate(plans.promoUntil)}</strong>.
          </div>
        )}

        <div className="intro-table">
          {(plans?.plans ?? []).map(p => (
            <div key={p.key} className={`intro-row ${p.key === planKey ? 'chosen' : ''}`}>
              <span className="intro-row-label">
                {p.label}
                {p.key === planKey && <em>escolhido</em>}
              </span>
              <span className="intro-row-prices">
                {plans?.promoActive && <s>{brl(p.price)}</s>}
                <strong>{brl(p.activePrice)}</strong>
              </span>
            </div>
          ))}
          {!plans && <div className="pix-loading"><Loader2 size={22} className="spin" /> Carregando valores...</div>}
        </div>

        <Button onClick={onContinue} fluid className="intro-continue">
          Seguir <ArrowRight size={18} />
        </Button>
      </div>

      <style>{`
        .verification-screen { min-height: 100%; background: var(--pv-bg); padding-bottom: 40px; font-family: 'Nunito', sans-serif; color: var(--pv-text); }
        .verification-header { display: flex; align-items: center; gap: 12px; padding: 22px 20px 26px; background: var(--pv-header); color: #fff; }
        .verification-header .back-btn { color: #fff; background: rgba(255,255,255,.18); border: none; border-radius: 50%; width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; padding: 0; flex-shrink: 0; cursor: pointer; }
        .intro-title { margin: 0; font-family: 'Quicksand', sans-serif; font-size: 20px; font-weight: 700; }
        .verification-header .subtitle { color: rgba(255,255,255,.9); margin: 2px 0 0; }
        .verification-body { padding: 20px 16px 0; display: flex; flex-direction: column; gap: 14px; }
        .intro-hero { display: flex; gap: 14px; align-items: center; background: var(--pv-card); border-radius: 24px; padding: 18px; color: var(--pv-accent); box-shadow: 0 4px 20px rgba(124,92,191,.12); }
        .intro-hero h2 { margin: 0 0 4px; font-family: 'Quicksand', sans-serif; font-size: 16px; color: var(--pv-text); }
        .intro-hero p { margin: 0; font-size: 13px; color: var(--pv-sub); line-height: 1.4; }
        .intro-promo { background: #fff3e0; color: #b0561c; border-radius: 16px; padding: 12px 14px; font-size: 13px; font-weight: 700; text-align: center; }
        .intro-table { background: var(--pv-card); border-radius: 24px; padding: 6px 8px; box-shadow: 0 4px 20px rgba(124,92,191,.12); }
        .intro-row { display: flex; justify-content: space-between; align-items: center; padding: 14px 12px; border-radius: 16px; }
        .intro-row + .intro-row { border-top: 1px solid rgba(124,92,191,.1); }
        .intro-row.chosen { background: rgba(124,92,191,.12); }
        .intro-row-label { font-weight: 800; font-size: 15px; display: flex; align-items: center; gap: 8px; }
        .intro-row-label em { font-style: normal; font-size: 10px; font-weight: 800; background: var(--pv-accent); color: #fff; padding: 2px 8px; border-radius: 10px; text-transform: uppercase; letter-spacing: .4px; }
        .intro-row-prices { display: flex; flex-direction: column; align-items: flex-end; }
        .intro-row-prices s { font-size: 12px; color: var(--pv-sub); }
        .intro-row-prices strong { font-size: 17px; color: var(--pv-accent); }
        .intro-continue { margin-top: 8px; height: 54px; border-radius: 18px; font-weight: 800; display: flex; align-items: center; justify-content: center; gap: 8px; }
        .pix-loading { display: flex; align-items: center; gap: 8px; color: var(--pv-sub); font-size: 14px; padding: 16px; justify-content: center; }
        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
};

// Fluxo de verificação: 0) tela informativa com os valores, 1) pagar via Pix, 2) comprovante de PAGAMENTO e documento.
const SUBMIT_ERRORS: Record<string, string> = {
  paid_amount_invalid: 'Informe o valor pago, como 0,99 ou 29,99.',
  payment_proof_required: 'Anexe o comprovante de pagamento.',
  charge_not_found: 'Gere a cobrança Pix antes de enviar o comprovante.',
  receipt_already_used: 'Este comprovante já foi usado em outra sala.',
  save_failed: 'Não foi possível salvar o comprovante. Tente novamente.',
  forbidden: 'Somente o criador da sala pode verificá-la.',
  not_fixed_room: 'Só salas fixas podem ser verificadas.',
  room_not_found: 'Sala não encontrada.',
  offline: 'Sem conexão com o servidor. Tente novamente.',
  timeout: 'O servidor não respondeu a tempo. Tente novamente.',
};

const centsLabel = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;

// Fluxo de verificação: 1) pagar via Pix, 2) enviar o comprovante de PAGAMENTO e o documento.
export const RoomVerification: React.FC<RoomVerificationProps> = ({ onBack, roomId }) => {
  const { t } = useTranslation();
  const { rooms, submitVerification, getPixPayment } = useEphemeralStore();
  const room = rooms.find(r => r.id === roomId);
  const [started, setStarted] = useState(false);

  const [pix, setPix] = useState<PixPayment | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [paymentProof, setPaymentProof] = useState<string | null>(null);
  const [idPhoto, setIdPhoto] = useState<string | null>(null);
  const [paidAmount, setPaidAmount] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const proofInputRef = useRef<HTMLInputElement>(null);
  const idInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    getPixPayment(roomId).then(res => { if (!cancelled) setPix(res); });
    return () => { cancelled = true; };
  }, [roomId, getPixPayment]);

  useEffect(() => {
    if (!pix || !pix.ok) return;
    let cancelled = false;
    QRCode.toDataURL(pix.brCode, { margin: 1, width: 220, errorCorrectionLevel: 'M' })
      .then(url => { if (!cancelled) setQrUrl(url); })
      .catch(() => { if (!cancelled) setQrUrl(null); });
    return () => { cancelled = true; };
  }, [pix]);

  if (!room) return null;

  if (!started) {
    return <VerificationIntro roomName={room.name} planKey={room.durationKey} onContinue={() => setStarted(true)} onBack={onBack} />;
  }

  const pickImage = (file: File | undefined, maxWidth: number, setter: (v: string) => void) => {
    if (!file) return;
    compressImage(file, maxWidth, 0.8).then(setter).catch(() => setter(''));
  };

  const copyPixCode = async () => {
    if (!pix || !pix.ok) return;
    try {
      await navigator.clipboard.writeText(pix.brCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  // O servidor confere o valor digitado com a cobrança da sala e se o comprovante ainda não foi usado.
  const handleSubmit = async () => {
    if (!paymentProof || !paidAmount.trim()) return;
    setIsSubmitting(true);
    setSubmitError(null);
    const res = await submitVerification(roomId, paymentProof, idPhoto, paidAmount.trim());
    setIsSubmitting(false);
    if (res.ok) {
      setIsSuccess(true);
      return;
    }
    if (res.error === 'amount_mismatch') {
      setSubmitError(`O valor do comprovante (${centsLabel(res.paidCents ?? 0)}) não confere com a cobrança desta sala (${centsLabel(res.expectedCents ?? 0)}).`);
      return;
    }
    setSubmitError(SUBMIT_ERRORS[res.error] ?? 'Não foi possível enviar. Tente novamente.');
  };

  if (isSuccess) {
    return (
      <div className="verification-screen success-state animate-fade-in">
        <div className="success-content">
          <div className="success-icon-wrapper shadow-glow">
            <CheckCircle size={60} className="icon-success" />
          </div>
          <h2 className="title-main-color">Comprovante enviado!</h2>
          <p>A sala <strong>{room.name}</strong> será liberada assim que o pagamento for conferido. O tempo de vida começa na liberação.</p>
          <Button onClick={onBack} fluid className="mt-xl">Voltar para Descoberta</Button>
        </div>
        <style>{`
          .verification-screen { padding: 40px 20px; min-height: 100vh; background: var(--bg-grey); display: flex; align-items: center; justify-content: center; text-align: center; }
          .success-content { max-width: 340px; }
          .success-icon-wrapper { width: 100px; height: 100px; background: white; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 30px; }
          .icon-success { color: #06D6A0; }
          .title-main-color { color: var(--primary-dark); font-weight: 800; margin-bottom: 15px; }
          .mt-xl { margin-top: 30px; }
        `}</style>
      </div>
    );
  }

  const expectedAmount = pix && pix.ok ? pix.amount : '';
  const amountMatches = !!expectedAmount && paidAmount.trim() !== ''
    && Math.round(Number(paidAmount.replace(',', '.')) * 100) === Math.round(Number(expectedAmount) * 100);
  const amountLabel = expectedAmount ? brl(expectedAmount) : null;
  const planLabel = pix && pix.ok ? pix.durationLabel : undefined;

  return (
    <div className="verification-screen ph-theme ph-page animate-fade-in">
      <header className="verification-header ph-page-header">
        <button className="ph-back-btn" onClick={onBack} aria-label="Voltar"><ChevronLeft size={24} /></button>
        <div className="header-text">
          <h1 className="title-main-color">{t('profile.owner_verification', 'Verificação de Proprietário')}</h1>
          <p className="subtitle">Sala: <strong>{room.name}</strong></p>
        </div>
      </header>

      <div className="verification-body">
        <Card className="info-card glass-panel shadow-sm">
          <Shield size={24} className="icon-main-color" />
          <div className="info-text">
            <h3>Por que verificar?</h3>
            <p>Salas verificadas ganham o selo de autenticidade e aparecem para todos no raio de alcance. Pague pelo Pix e envie o comprovante de pagamento.</p>
          </div>
        </Card>

        <section className="upload-section">
          <h3 className="section-title"><QrCode size={16} /> 1. Pague via Pix</h3>
          <Card className="pix-card glass-panel shadow-sm">
            {!pix && (
              <div className="pix-loading"><Loader2 size={22} className="spin" /> Gerando cobrança...</div>
            )}
            {pix && !pix.ok && (
              <p className="pix-error">{PIX_ERRORS[pix.error] ?? 'Não foi possível gerar a cobrança Pix.'}</p>
            )}
            {pix && pix.ok && (
              <>
                {amountLabel && <p className="pix-amount">{amountLabel}</p>}
                {planLabel && <p className="pix-hint">Tempo de vida da sala: <strong>{planLabel}</strong></p>}
                {qrUrl ? (
                  <img className="pix-qr" src={qrUrl} alt="QR code para pagamento via Pix" width={220} height={220} />
                ) : (
                  <div className="pix-loading"><Loader2 size={22} className="spin" /> Gerando QR code...</div>
                )}
                <p className="pix-hint">Escaneie o QR code no app do seu banco ou use o código abaixo.</p>
                <div className="pix-copy-row">
                  <input className="pix-code" value={pix.brCode} readOnly onFocus={e => e.currentTarget.select()} aria-label="Pix copia e cola" />
                  <button type="button" className="pix-copy-btn" onClick={copyPixCode}>
                    {copied ? <CheckCircle size={16} /> : <Copy size={16} />}
                    {copied ? 'Copiado' : 'Copiar'}
                  </button>
                </div>
                <p className="pix-key">Chave Pix: <strong>{pix.key}</strong> · {pix.merchantName}</p>
              </>
            )}
          </Card>
        </section>

        <section className="upload-section">
          <h3 className="section-title"><Receipt size={16} /> 2. Comprovante de pagamento</h3>
          <p className="upload-desc">Print ou foto do comprovante do Pix (valor, data e destinatário visíveis).</p>
          <div className="input-group">
            <label className="amount-label" htmlFor="paid-amount">Valor pago (R$) {expectedAmount && <span>· esperado {brl(expectedAmount)}</span>}</label>
            <input
              id="paid-amount"
              className="amount-input"
              inputMode="decimal"
              placeholder={expectedAmount ? expectedAmount.replace('.', ',') : '0,00'}
              value={paidAmount}
              onChange={e => setPaidAmount(e.target.value)}
            />
            {paidAmount.trim() !== '' && !amountMatches && (
              <p className="amount-warn">O valor não confere com o valor da sala.</p>
            )}
          </div>
          <input ref={proofInputRef} type="file" accept="image/*" hidden onChange={e => pickImage(e.target.files?.[0], 1200, setPaymentProof)} />
          <div className={`upload-box ${paymentProof ? 'has-file' : ''}`} onClick={() => proofInputRef.current?.click()}>
            {paymentProof ? (
              <div className="file-preview"><CheckCircle size={20} className="icon-success" /><span>Comprovante anexado</span></div>
            ) : (
              <><Camera size={32} className="upload-icon" /><span>Tirar ou anexar comprovante</span></>
            )}
          </div>
          <label className="paid-field">
            <span>Valor pago no comprovante</span>
            <input
              className="paid-input"
              inputMode="decimal"
              placeholder={amountLabel ? amountLabel.replace('R$ ', '') : '0,00'}
              value={paidAmount}
              onChange={e => setPaidAmount(e.target.value)}
            />
          </label>
        </section>

        <section className="upload-section">
          <h3 className="section-title">{t('profile.upload_id', 'Documento de Identidade')}</h3>
          <p className="upload-desc">Foto nítida do RG, CNH ou Passaporte do proprietário.</p>
          <input ref={idInputRef} type="file" accept="image/*" hidden onChange={e => pickImage(e.target.files?.[0], 1000, setIdPhoto)} />
          <div className={`upload-box ${idPhoto ? 'has-file' : ''}`} onClick={() => idInputRef.current?.click()}>
            {idPhoto ? (
              <div className="file-preview"><CheckCircle size={20} className="icon-success" /><span>Documento anexado</span></div>
            ) : (
              <><Camera size={32} className="upload-icon" /><span>Tirar ou anexar foto</span></>
            )}
          </div>
        </section>

        <div className="submission-actions">
          {submitError && <p className="submit-error" role="alert">{submitError}</p>}
          <Button
            onClick={handleSubmit}
            fluid
            disabled={!paymentProof || !paidAmount.trim() || isSubmitting}
            className="submit-btn shadow-glow"
          >
            {isSubmitting ? <><Loader2 size={20} className="spin" /> Enviando...</> : 'Enviar para verificação'}
          </Button>
          <p className="security-note">Seus dados são usados apenas para conferir o pagamento e a titularidade da sala.</p>
        </div>
      </div>

      <style>{`
        .verification-screen { min-height: 100dvh; background: var(--pv-bg); color: var(--pv-text); padding-bottom: 40px; font-family: 'Nunito', sans-serif; }
        .verification-header { padding: 25px 20px; display: flex; align-items: center; gap: 15px; margin-bottom: 20px; }
        .back-btn { background: none; border: none; color: var(--primary-dark); cursor: pointer; padding: 5px; }
        .header-text h1 { font-size: 1.2rem; margin: 0; font-weight: 800; }
        .subtitle { font-size: 0.85rem; color: var(--text-secondary); margin: 2px 0 0; }

        .verification-body { padding: 0 20px; display: flex; flex-direction: column; gap: 25px; }
        .info-card { display: flex; gap: 15px; padding: 18px; border-radius: 24px; background: white; }
        .icon-main-color { color: var(--primary-color); flex-shrink: 0; }
        .info-text h3 { margin: 0 0 5px; font-size: 1rem; color: var(--primary-dark); font-weight: 700; }
        .info-text p { margin: 0; font-size: 0.8rem; color: var(--text-secondary); line-height: 1.5; }

        .upload-section { display: flex; flex-direction: column; gap: 8px; }
        .section-title { display: flex; align-items: center; gap: 6px; font-size: 0.9rem; color: var(--primary-dark); font-weight: 800; margin: 0 0 2px 5px; }
        .upload-desc { font-size: 0.75rem; color: #777; margin: 0 0 5px 5px; line-height: 1.4; }

        .pix-card { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 18px; border-radius: 24px; background: white; text-align: center; }
        .pix-loading { display: flex; align-items: center; gap: 8px; color: var(--text-secondary); font-size: 0.85rem; padding: 20px 0; }
        .pix-error { color: #e67e22; font-size: 0.85rem; font-weight: 600; margin: 8px 0; }
        .pix-amount { margin: 0; font-size: 1.4rem; font-weight: 800; color: var(--primary-dark); }
        .pix-qr { width: 220px; height: 220px; border-radius: 12px; background: white; }
        .pix-hint { margin: 0; font-size: 0.75rem; color: #777; }
        .pix-copy-row { width: 100%; display: flex; gap: 8px; align-items: stretch; }
        .pix-code { flex: 1; min-width: 0; border: 1px solid #ddd; border-radius: 12px; padding: 8px 10px; font-size: 0.7rem; color: #555; background: #fafafa; }
        .pix-copy-btn { display: flex; align-items: center; gap: 6px; border: none; border-radius: 12px; padding: 0 12px; background: var(--pv-accent); color: #fff; font-weight: 700; font-size: 0.8rem; cursor: pointer; }
        .pix-key { margin: 0; font-size: 0.75rem; color: #777; word-break: break-all; }

        .upload-box {
          height: 120px; background: var(--pv-card); border: 2px dashed var(--pv-accent-light); border-radius: 24px;
          display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 12px; color: #999; cursor: pointer; transition: all 0.2s;
        }
        .upload-box:hover { border-color: var(--primary-color); background: rgba(138, 136, 251, 0.02); }
        .upload-box.has-file { border-style: solid; border-color: #06D6A0; background: rgba(6, 214, 160, 0.05); color: #06D6A0; }
        .upload-icon { opacity: 0.5; }
        .upload-box span { font-size: 0.85rem; font-weight: 700; }

        .paid-field { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
        .paid-field span { font-size: 0.85rem; font-weight: 700; color: var(--primary-dark); margin-left: 5px; }
        .paid-input { border: 1px solid #ddd; border-radius: 16px; padding: 12px 14px; font-size: 1rem; background: white; font-variant-numeric: tabular-nums; }
        .submit-error { color: #d35400; font-size: 0.85rem; font-weight: 700; margin: 0 0 12px; line-height: 1.4; }
        .file-preview { display: flex; align-items: center; gap: 8px; font-weight: 800; color: #06D6A0; }

        .submission-actions { margin-top: 10px; text-align: center; }
        .submit-btn { height: 55px; border-radius: 18px; font-weight: 800; font-size: 1rem; }
        .verification-screen .button-primary { background: var(--pv-accent); }
        .verification-screen .info-card, .verification-screen .pix-card { background: var(--pv-card); }
        .verification-screen .info-text h3, .verification-screen .section-title { color: var(--pv-text); }
        .verification-screen .upload-desc, .verification-screen .pix-hint, .verification-screen .pix-key, .verification-screen .security-note { color: var(--pv-sub); }
        .verification-screen .paid-input, .verification-screen .pix-code { background: var(--pv-input-bg); color: var(--pv-text); border-color: var(--pv-accent-light); }
        .security-note { font-size: 0.7rem; color: #999; margin-top: 15px; font-weight: 500; }

        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

        .shadow-glow { box-shadow: 0 10px 30px rgba(138, 136, 251, 0.2); }
        .icon-success { color: #06D6A0; }
        .amount-label { font-size: 0.85rem; font-weight: 700; color: #666; margin-left: 5px; }
        .amount-label span { font-weight: 600; color: #999; }
        .amount-input { height: 48px; border-radius: 16px; border: 2px solid #eee; padding: 0 14px; font-size: 1rem; font-weight: 700; color: var(--primary-dark); background: white; }
        .amount-input:focus { outline: none; border-color: var(--primary-color); }
        .amount-warn { margin: 0 0 0 5px; font-size: 0.75rem; font-weight: 700; color: #e67e22; }
      `}</style>
    </div>
  );
};
