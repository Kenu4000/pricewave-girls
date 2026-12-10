"use client";

import { useMemo, useState } from "react";
import {
  buildJunkHistoryViewSections,
  countJunkHistoryItems,
  filterJunkHistoryGroupsByCondition,
  listJunkHistoryConditions,
  takeJunkHistoryItems,
  type JunkHistoryViewGroup,
  type JunkHistoryViewItem,
} from "@/lib/junk-history-view";
import type { OtherShopSnapshotData } from "@/lib/other-shop-html-snapshot";
import { buildSurugayaOtherShopUrl } from "@/lib/surugaya-other-shop-url";
import styles from "./JunkHistorySections.module.css";

type CurrentOfferItem = {
  id: string | number;
  storeName: string | null;
  condition: string;
  price: number;
};

type JunkHistorySectionsProps = {
  items: JunkHistoryViewItem[];
  latestSnapshotAt: string | null;
  otherShopSnapshot: OtherShopSnapshotData | null;
  surugayaUrl: string;
};

export function JunkHistorySections({
  items,
  latestSnapshotAt,
  otherShopSnapshot,
  surugayaUrl,
}: JunkHistorySectionsProps) {
  const sections = useMemo(
    () => buildJunkHistoryViewSections(items, latestSnapshotAt),
    [items, latestSnapshotAt],
  );
  const currentGroup = sections.current[0] ?? null;
  const currentOtherShopItems = useMemo<CurrentOfferItem[]>(() => {
    if (otherShopSnapshot) {
      return otherShopSnapshot.items.map((item, index) => ({
        id: `snapshot-${index}`,
        storeName: item.storeName,
        condition: item.condition,
        price: item.price,
      }));
    }
    return currentGroup?.items
      .filter((item) => item.sourceType === "other_shop")
      .map((item) => ({
        id: item.id,
        storeName: item.storeName,
        condition: item.condition,
        price: item.price,
      })) ?? [];
  }, [currentGroup, otherShopSnapshot]);
  const currentCount = countJunkHistoryItems(sections.current);
  const pastCount = countJunkHistoryItems(sections.past);
  const otherShopUrl = useMemo(() => buildSurugayaOtherShopUrl(surugayaUrl), [surugayaUrl]);
  const capturedAt = otherShopSnapshot?.capturedAt ?? currentGroup?.checkedAt ?? null;

  return (
    <section className={`card ${styles.panel}`}>
      <div className={styles.summary}>
        <h2>ジャンク・他ショップ履歴</h2>
        <span className="muted">過去{pastCount.toLocaleString("ja-JP")}件保存</span>
      </div>

      <div className={styles.sections}>
        <CurrentOffersSection
          capturedAt={capturedAt}
          currentCount={currentCount}
          items={currentOtherShopItems}
          otherShopUrl={otherShopUrl}
        />
        <HistorySection
          emptyMessage="重複を除いた過去データはありません。"
          groups={sections.past}
          key={surugayaUrl}
          title="過去データ"
        />
      </div>
    </section>
  );
}

function CurrentOffersSection({
  otherShopUrl,
  items,
  capturedAt,
  currentCount,
}: {
  otherShopUrl: string | null;
  items: CurrentOfferItem[];
  capturedAt: string | null;
  currentCount: number;
}) {
  return (
    <section>
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitle}>
          <h3>販売中</h3>
          <span className="muted">
            {capturedAt ? `取得 ${formatDateTime(capturedAt)}` : "保存データなし"}
          </span>
        </div>
        {otherShopUrl ? (
          <a className="button secondary" href={otherShopUrl} rel="noreferrer" target="_blank">
            現在の一覧を駿河屋で開く
          </a>
        ) : null}
      </div>

      {items.length > 0 ? (
        <div className={styles.surugayaList}>
          <div className={styles.desktopHeader} aria-hidden="true">
            <span>商品状態</span>
            <span>店舗</span>
            <span>価格</span>
            <span />
          </div>
          {items.map((item) => (
            <article className={styles.offerRow} key={item.id}>
              <div className={styles.offerCondition}>
                <span className={styles.offerType}>中古商品</span>
                <strong>{item.condition || "状態不明"}</strong>
              </div>
              <div className={styles.offerStore}>
                <span className={styles.mobileLabel}>店舗</span>
                <span>{item.storeName ?? "店舗名不明"}</span>
              </div>
              <div className={styles.offerPrice}>
                <span className={styles.mobileLabel}>価格</span>
                <strong>{formatPrice(item.price)}</strong>
                <small>税込</small>
              </div>
              {otherShopUrl ? (
                <a
                  className={`button secondary ${styles.offerAction}`}
                  href={otherShopUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  駿河屋で見る
                </a>
              ) : null}
            </article>
          ))}
        </div>
      ) : (
        <p className={styles.empty}>
          {capturedAt
            ? "この取得時点では他店舗の販売データを確認できませんでした。"
            : `保存済みの他店舗一覧はありません。販売中データ${currentCount.toLocaleString("ja-JP")}件は履歴用として保持されています。`}
        </p>
      )}
    </section>
  );
}

function HistorySection({
  title,
  groups,
  emptyMessage,
}: {
  title: string;
  groups: JunkHistoryViewGroup[];
  emptyMessage: string;
}) {
  const [conditionFilter, setConditionFilter] = useState("");
  const [expanded, setExpanded] = useState(false);
  const conditionOptions = useMemo(() => listJunkHistoryConditions(groups), [groups]);
  const filteredGroups = useMemo(
    () => filterJunkHistoryGroupsByCondition(groups, conditionFilter),
    [groups, conditionFilter],
  );
  const totalCount = countJunkHistoryItems(groups);
  const filteredCount = countJunkHistoryItems(filteredGroups);
  const visibleGroups = expanded ? filteredGroups : takeJunkHistoryItems(filteredGroups, 5);
  const visibleCount = countJunkHistoryItems(visibleGroups);

  return (
    <section>
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitle}>
          <h3>
            {filteredCount > 5 ? (
              <button
                aria-expanded={expanded}
                aria-controls="past-junk-history"
                className={styles.historyToggle}
                onClick={() => setExpanded((value) => !value)}
                type="button"
              >
                {title} <span>{expanded ? "格納 ▴" : "展開 ▾"}</span>
              </button>
            ) : title}
          </h3>
          <span className="muted">
            {visibleCount < filteredCount
              ? `最新${visibleCount}件 / ${filteredCount.toLocaleString("ja-JP")}件`
              : `${filteredCount.toLocaleString("ja-JP")}件`}
            {conditionFilter ? `（全${totalCount.toLocaleString("ja-JP")}件）` : ""}
          </span>
        </div>

        {conditionOptions.length > 0 ? (
          <label className={styles.filterControl}>
            <span>状態で絞り込み</span>
            <select
              onChange={(event) => setConditionFilter(event.target.value)}
              value={conditionFilter}
            >
              <option value="">すべての状態</option>
              {conditionOptions.map((condition) => (
                <option key={condition} value={condition}>
                  {condition}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {filteredCount > 0 ? (
        <div className="table-wrap" id="past-junk-history">
          <table>
            <thead>
              <tr>
                <th>確認日時</th>
                <th>種別</th>
                <th>店舗名</th>
                <th>状態</th>
                <th>価格</th>
              </tr>
            </thead>
            <tbody>
              {visibleGroups.flatMap((group) =>
                group.items.map((item, index) => {
                  const isFirstInCapture = index === 0;
                  const isLastInCapture = index === group.items.length - 1;
                  return (
                    <tr className={isLastInCapture ? styles.groupEnd : undefined} key={item.id}>
                      <td className={styles.dateCell}>
                        {isFirstInCapture ? formatDateTime(group.checkedAt) : ""}
                      </td>
                      <td className={styles.sourceCell}>{formatSource(item.sourceType)}</td>
                      <td className={styles.storeCell}>{item.storeName ?? "—"}</td>
                      <td className={styles.conditionCell}>{item.condition}</td>
                      <td className={styles.priceCell}>{formatPrice(item.price)}</td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={styles.empty}>
          {conditionFilter ? "選択した状態に該当するデータはありません。" : emptyMessage}
        </p>
      )}
    </section>
  );
}

function formatSource(sourceType: string): string {
  return sourceType === "other_shop" ? "他ショップ" : "状態違い";
}

function formatPrice(price: number): string {
  return `${price.toLocaleString("ja-JP")}円`;
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("ja-JP");
}
