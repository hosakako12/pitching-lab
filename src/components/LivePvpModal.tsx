import React, { useState } from 'react';
import { ArrowLeftRight, Award, Check, Copy, LogOut, Play, Radio, RotateCcw, Users } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import {
  buildRoomUrl,
  generateRoomCode,
  normalizeRoomCode,
  type PvpRole,
} from '../net/p2pRoom';
import { careerRankOf, PERKS } from '../sim/career';
import { DUEL_FORMAT_JA, type DuelFormat } from '../sim/duel';
import { usePitchStore } from '../store/usePitchStore';
import { Sheet } from './Sheet';

const ROLE_OPTIONS: Array<[PvpRole, string]> = [
  ['pitch', '投手で対戦'],
  ['bat', '打者で対戦'],
];

const FORMAT_OPTIONS: Array<[DuelFormat, string]> = [
  ['inning', DUEL_FORMAT_JA.inning],
  ['atbat', DUEL_FORMAT_JA.atbat],
];

export const LivePvpModal: React.FC = () => {
  const show = usePitchStore((s) => s.showPvpModal);
  const setShow = usePitchStore((s) => s.setShowPvpModal);
  const pvp = usePitchStore((s) => s.pvp);
  const openPvpRoom = usePitchStore((s) => s.openPvpRoom);
  const leavePvpRoom = usePitchStore((s) => s.leavePvpRoom);
  const swapPvpRoles = usePitchStore((s) => s.swapPvpRoles);
  const rematchPvp = usePitchStore((s) => s.rematchPvp);
  const setPvpFormat = usePitchStore((s) => s.setPvpFormat);

  const [roleChoice, setRoleChoice] = useState<PvpRole | null>(null);
  const [codeDraft, setCodeDraft] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!show) return null;

  const role: PvpRole = roleChoice ?? (pvp.inviteRoomCode ? 'bat' : 'pitch');
  const format: DuelFormat = pvp.format;
  const codeInput = codeDraft ?? pvp.inviteRoomCode ?? '';

  const copyInviteUrl = async (code: string) => {
    let url: string;
    try {
      url = buildRoomUrl(code);
    } catch {
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setFallbackUrl(null);
        setTimeout(() => setCopied(false), 2200);
        return;
      }
    } catch {
      // fall through to manual URL display
    }
    setFallbackUrl(url);
  };

  const handleCreateRoom = () => {
    uiTick('throw');
    setErrorMsg(null);
    const code = generateRoomCode();
    openPvpRoom(code, role, format);
    void copyInviteUrl(code);
  };

  const handleJoinRoom = () => {
    const normalized = normalizeRoomCode(codeInput);
    if (!normalized) {
      setErrorMsg('6文字の英数字ルームコードを入力してください（例: A7K9M2）');
      return;
    }
    uiTick('throw');
    setErrorMsg(null);
    setFallbackUrl(null);
    setCodeDraft(null);
    openPvpRoom(normalized, role, format);
  };

  const peerRank = pvp.peerLevel !== null ? careerRankOf(pvp.peerLevel) : null;

  return (
    <Sheet title="リアタイ通信対戦（P2P）" onClose={() => setShow(false)}>
      {pvp.status === 'idle' ? (
        <>
          <p className="sheet-note">
            サーバー不要のWebRTC直結通信で、友達とリアルタイムに「投手 vs 打者」の1on1真剣勝負ができます。
          </p>

          <div className="field" role="group" aria-label="担当ポジション">
            <span>ポジション</span>
            <div className="segment">
              {ROLE_OPTIONS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={role === id ? 'on' : ''}
                  aria-pressed={role === id}
                  onClick={() => {
                    if (role !== id) uiTick('toggle');
                    setRoleChoice(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="field" role="group" aria-label="勝負ルール">
            <span>勝負ルール</span>
            <div className="segment">
              {FORMAT_OPTIONS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={format === id ? 'on' : ''}
                  aria-pressed={format === id}
                  onClick={() => {
                    if (format !== id) uiTick('toggle');
                    setPvpFormat(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="pvp-create-box">
            <button type="button" className="pvp-btn primary" onClick={handleCreateRoom}>
              <Radio size={15} strokeWidth={2} aria-hidden="true" />
              <span>ルームを作成して招待</span>
            </button>
            <small className="pvp-hint">ルーム作成と同時に招待URLをクリップボードへコピーします</small>
          </div>

          <div className="pvp-divider" aria-hidden="true">
            <span>またはルームコードで参加</span>
          </div>

          <div className="pvp-join-row">
            <input
              type="text"
              className="pvp-code-input"
              value={codeInput}
              maxLength={8}
              placeholder="A7K9M2"
              aria-label="ルームコード"
              onChange={(e) => {
                setCodeDraft(e.target.value.toUpperCase());
                if (errorMsg) setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleJoinRoom();
              }}
            />
            <button type="button" className="pvp-btn secondary" onClick={handleJoinRoom}>
              参加する
            </button>
          </div>

          {errorMsg && (
            <p className="pvp-error" role="alert">
              {errorMsg}
            </p>
          )}
        </>
      ) : (
        <>
          <div className={`pvp-status-card ${pvp.status}`}>
            <div className="pvp-status-top">
              <span className="pvp-conn-pill">
                <i className={`pvp-dot ${pvp.status}`} aria-hidden="true" />
                {pvp.status === 'connected' ? 'P2P 接続済み' : '相手の接続を待機中…'}
              </span>
              <span className="pvp-role-tag">
                あなた: {pvp.role === 'pitch' ? '投手' : '打者'}
              </span>
            </div>

            <div className="pvp-room-row">
              <div>
                <small>ルームコード</small>
                <strong className="pvp-room-code" aria-label={`ルームコード ${pvp.roomCode}`}>
                  {pvp.roomCode}
                </strong>
              </div>
              <button
                type="button"
                className="pvp-copy-btn"
                onClick={() => {
                  uiTick('toggle');
                  void copyInviteUrl(pvp.roomCode);
                }}
              >
                {copied ? <Check size={14} strokeWidth={2.2} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.9} aria-hidden="true" />}
                <span>{copied ? 'コピー済' : '招待URLをコピー'}</span>
              </button>
            </div>

            {fallbackUrl && (
              <div className="pvp-fallback-url">
                <small>このURLを友達に共有してください:</small>
                <input
                  type="text"
                  readOnly
                  value={fallbackUrl}
                  aria-label="招待URL"
                  onFocus={(e) => e.currentTarget.select()}
                />
              </div>
            )}
          </div>

          <div className="pvp-peer-card" aria-label="対戦相手">
            <div className="pvp-peer-head">
              <Users size={15} strokeWidth={1.9} aria-hidden="true" />
              {pvp.status === 'connected' ? (
                <div className="pvp-peer-info">
                  <strong>相手: {pvp.peerName ?? '接続済み'}</strong>
                  {pvp.peerLevel !== null && peerRank && (
                    <span
                      className="career-rank-badge"
                      style={{
                        color: peerRank.color,
                        borderColor: `${peerRank.color}66`,
                        background: `${peerRank.color}1c`,
                      }}
                    >
                      <Award size={11} strokeWidth={2.2} aria-hidden="true" />
                      {pvp.peerRankJa ?? peerRank.nameJa} Lv.{pvp.peerLevel}
                    </span>
                  )}
                </div>
              ) : (
                <span className="pvp-peer-wait">相手: 接続待ち…（招待URLを送ってください）</span>
              )}
            </div>
            {pvp.status === 'connected' && pvp.peerPerks.length > 0 && (
              <div className="pvp-peer-perks" aria-label="相手の特殊能力">
                {pvp.peerPerks.map((id) => (
                  <span key={id} className={`perk-pill mini ${PERKS[id].tier} on`}>
                    {PERKS[id].nameJa}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="field" role="group" aria-label="勝負ルール">
            <span>勝負ルール</span>
            <div className="segment">
              {FORMAT_OPTIONS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={pvp.format === id ? 'on' : ''}
                  aria-pressed={pvp.format === id}
                  onClick={() => {
                    if (pvp.format !== id) uiTick('toggle');
                    setPvpFormat(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="pvp-actions">
            <button
              type="button"
              className="pvp-btn primary"
              onClick={() => {
                uiTick('menu');
                setShow(false);
              }}
            >
              <Play size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>試合画面へ</span>
            </button>
            <div className="pvp-actions-row">
              <button
                type="button"
                className="pvp-btn secondary"
                onClick={() => {
                  uiTick('toggle');
                  swapPvpRoles();
                }}
              >
                <ArrowLeftRight size={14} strokeWidth={1.9} aria-hidden="true" />
                <span>攻守交代</span>
              </button>
              <button
                type="button"
                className="pvp-btn secondary"
                onClick={() => {
                  uiTick('throw');
                  rematchPvp();
                }}
              >
                <RotateCcw size={14} strokeWidth={1.9} aria-hidden="true" />
                <span>再戦</span>
              </button>
            </div>
            <button
              type="button"
              className="pvp-btn danger"
              onClick={() => {
                uiTick('menu');
                leavePvpRoom();
                setFallbackUrl(null);
              }}
            >
              <LogOut size={14} strokeWidth={1.9} aria-hidden="true" />
              <span>ルーム退出</span>
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
};
