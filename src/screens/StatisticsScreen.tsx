import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  DeviceEventEmitter,
} from 'react-native';
import dayjs from 'dayjs';
import { useFocusEffect } from '@react-navigation/native';
import { BarChart, LineChart } from 'react-native-gifted-charts';
import { transactionDao } from '../database/transactionDao';
import { recurringDao } from '../database/recurringDao';
import { getRecurringOccurrencesForMonth, RecurringOccurrence } from '../utils/recurringUtils';
import { getNicknameCreatedAt, getManualInstallment, getMonthlyBudget } from '../storage/mmkv';
import { RecurringRule, Transaction } from '../types/budget';

export const StatisticsScreen = ({ navigation }: any) => {
  const nicknameCreatedAtStr = getNicknameCreatedAt();
  const nicknameStartYear = dayjs(nicknameCreatedAtStr).year();
  const currentYearNum = dayjs().year();
  const todayStr = dayjs().format('YYYY-MM-DD');

  // 닉네임 설정 연도를 시작 연도로 설정 (최소 startYear ~ 최대 5년 롤링 윈도우)
  const availableYears = useMemo(() => {
    const rawYears: number[] = [];
    for (
      let y = Math.max(nicknameStartYear, currentYearNum - 4);
      y <= Math.max(nicknameStartYear, currentYearNum);
      y++
    ) {
      rawYears.push(y);
    }
    return rawYears.length > 0 ? rawYears : [currentYearNum];
  }, [nicknameStartYear, currentYearNum]);
  const minSelectableYear = availableYears[0];
  const maxSelectableYear = availableYears[availableYears.length - 1];

  const [selectedYear, setSelectedYear] = useState<number>(currentYearNum);
  const [activeTab, setActiveTab] = useState<'MONTHLY' | 'YEARLY'>('MONTHLY');

  // 월별 탭 선택 (1월 ~ 12월, 기본값: 오늘 날짜의 월)
  const [selectedMonth, setSelectedMonth] = useState<number>(dayjs().month() + 1);

  // 연도별 하단 탭 선택 (기본값: 오늘 날짜의 연도)
  const [selectedYearTab, setSelectedYearTab] = useState<number>(currentYearNum);

  const [yearTransactions, setYearTransactions] = useState<Transaction[]>([]);
  const [recurringRules, setRecurringRules] = useState<RecurringRule[]>([]);
  const [allInstallmentTxs, setAllInstallmentTxs] = useState<Transaction[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  // 막대 차트 터치 툴팁 상태 (선택 막대 인덱스, 측정된 말풍선 너비, 바 터치 여부 플래그)
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(null);
  const [tooltipWidth, setTooltipWidth] = useState<number>(100);
  const barTouchActiveRef = useRef<boolean>(false);

  useEffect(() => {
    setSelectedBarIndex(null);
  }, [selectedYear, activeTab]);

  const loadStatsData = useCallback(() => {
    const txs = transactionDao.getTransactionsByYear(String(selectedYear));
    setYearTransactions(txs);
    setRecurringRules(recurringDao.getAllRecurringRules());
    setAllInstallmentTxs(transactionDao.getAllInstallmentTransactions());
    setRefreshTick((v) => v + 1);
  }, [selectedYear]);

  // 화면 진입/활성화 및 거래 변경 이벤트 시 데이터 실시간 자동 재집계
  useFocusEffect(
    useCallback(() => {
      const now = dayjs();
      setSelectedMonth(now.month() + 1);
      setSelectedYearTab(now.year());
      loadStatsData();
    }, [loadStatsData])
  );

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('TRANSACTION_UPDATED', () => {
      loadStatsData();
    });
    return () => sub.remove();
  }, [loadStatsData]);

  // 선택된 연도의 1~12월 정기결제/적금 도래 내역을 1회만 산출하여 월간/카드사/적금 집계에서 재사용
  const selectedYearOccurrencesByMonth = useMemo<RecurringOccurrence[][]>(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      const monthPrefix = `${selectedYear}-${String(m).padStart(2, '0')}`;
      return getRecurringOccurrencesForMonth(recurringRules, monthPrefix, todayStr);
    });
  }, [selectedYear, recurringRules, todayStr]);

  // 1~12월 각 월별 총 지출 및 적금 집계 (할부 분할액 & 공휴일/주말 이관 반영 정기결제)
  const monthlyExpenseData = useMemo(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      const monthPrefix = `${selectedYear}-${String(m).padStart(2, '0')}`;

      // 1. 실제 DB 내역 (할부 청구액 계산)
      const mtxs = yearTransactions.filter((tx) => tx.date.startsWith(monthPrefix));

      let expense = mtxs
        .filter((tx) => tx.categoryType === 'EXPENSE')
        .reduce((sum, tx) => {
          if (tx.installmentType === 'INSTALLMENT' && tx.installmentMonths > 1) {
            return sum + Math.round(tx.amount / tx.installmentMonths);
          }
          return sum + tx.amount;
        }, 0);

      let savings = mtxs
        .filter((tx) => tx.categoryType === 'SAVINGS' && tx.date <= todayStr)
        .reduce((sum, tx) => sum + tx.amount, 0);

      // 2. 정기결제/적금 내역 반영 (사전 계산된 당해 연도 월별 도래 목록 재사용)
      selectedYearOccurrencesByMonth[i].forEach(({ rule }) => {
        if (rule.categoryType === 'EXPENSE') {
          expense += rule.amount;
        } else if (rule.categoryType === 'SAVINGS') {
          savings += rule.amount;
        }
      });

      return { month: m, monthName: `${m}월`, expense, savings };
    });
  }, [selectedYear, yearTransactions, selectedYearOccurrencesByMonth, todayStr]);

  // 1~12월 월별 할부 청구금액 선 그래프(LineChart) 데이터 계산 (전월/전년도 시작 잔여 할부 + 수동 할부금)
  const lineChartData = useMemo(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      const monthPrefix = `${selectedYear}-${String(m).padStart(2, '0')}`;
      const targetYear = selectedYear;
      const targetMonth = m;

      const autoInstallment = allInstallmentTxs.reduce((sum, tx) => {
        const txYear = Number(tx.date.slice(0, 4));
        const txMonth = Number(tx.date.slice(5, 7));
        const monthsElapsed = (targetYear - txYear) * 12 + (targetMonth - txMonth);
        if (monthsElapsed >= 0 && monthsElapsed < tx.installmentMonths) {
          return sum + Math.round(tx.amount / tx.installmentMonths);
        }
        return sum;
      }, 0);

      const manualInstallment = getManualInstallment(monthPrefix);
      const totalInstallment = autoInstallment + manualInstallment;

      return { value: totalInstallment / 10000, label: `${m}월` };
    });
  }, [selectedYear, allInstallmentTxs, refreshTick]);

  // gifted-charts 차트 바 데이터 생성 (선택된 막대는 주황색 하이라이트)
  const BAR_CHART_HEIGHT = 180;
  const BAR_WIDTH = 16;
  const BAR_SPACING = 14;
  const BAR_INITIAL_SPACING = 14;
  const BAR_Y_AXIS_WIDTH = 40;

  const barData = useMemo(
    () =>
      monthlyExpenseData.map((d, idx) => ({
        value: d.expense / 10000, // 만원 단위 표기
        rawExpense: d.expense,
        label: d.monthName,
        frontColor: selectedBarIndex === idx ? '#FF9800' : '#2196F3',
      })),
    [monthlyExpenseData, selectedBarIndex]
  );

  // 최고 높이 막대 위 말풍선이 잘리지 않도록 상단 25% 여유치 확보 (4섹션 배수 정렬)
  const barChartMaxValue = useMemo(() => {
    const maxVal = monthlyExpenseData.reduce(
      (max, d) => Math.max(max, d.expense / 10000),
      0
    );
    if (maxVal <= 0) return 10;
    return Math.max(4, Math.ceil((maxVal * 1.25) / 4) * 4);
  }, [monthlyExpenseData]);

  const barChartTotalWidth =
    BAR_Y_AXIS_WIDTH + BAR_INITIAL_SPACING + 12 * (BAR_WIDTH + BAR_SPACING) + 8;

  const totalYearExpense = useMemo(
    () => monthlyExpenseData.reduce((sum, d) => sum + d.expense, 0),
    [monthlyExpenseData]
  );
  const totalYearSavings = useMemo(
    () => monthlyExpenseData.reduce((sum, d) => sum + d.savings, 0),
    [monthlyExpenseData]
  );

  // 선택된 월의 카드사별 지출 합계 집계 (오늘 날짜 이하 정기결제 포함, 메모이제이션)
  const monthCardStats = useMemo(() => {
    const monthPrefix = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
    const monthTxs = yearTransactions.filter(
      (tx) => tx.date.startsWith(monthPrefix) && tx.categoryType === 'EXPENSE'
    );

    const companyMap: { [company: string]: number } = {};
    let totalMonthExpense = 0;

    monthTxs.forEach((tx) => {
      const companyName =
        tx.paymentType === 'CARD'
          ? tx.cardCompany || '기타 카드'
          : '💵 현금';

      const amountToUse = (tx.installmentType === 'INSTALLMENT' && tx.installmentMonths > 1)
        ? Math.round(tx.amount / tx.installmentMonths)
        : tx.amount;

      companyMap[companyName] = (companyMap[companyName] || 0) + amountToUse;
      totalMonthExpense += amountToUse;
    });

    const occurrences = selectedYearOccurrencesByMonth[selectedMonth - 1] || [];
    occurrences.forEach(({ rule, effectiveDate }) => {
      if (rule.categoryType === 'EXPENSE') {
        const alreadyInDb = monthTxs.some(
          (tx) =>
            tx.isRecurring &&
            tx.merchant === rule.merchant &&
            tx.amount === rule.amount &&
            tx.date === effectiveDate
        );
        if (alreadyInDb) return;

        const companyName =
          rule.paymentType === 'CARD'
            ? rule.cardCompany || '기타 카드'
            : '💵 현금';
        companyMap[companyName] = (companyMap[companyName] || 0) + rule.amount;
        totalMonthExpense += rule.amount;
      }
    });

    const result = Object.keys(companyMap).map((company) => {
      const amount = companyMap[company];
      const percentage =
        totalMonthExpense > 0
          ? ((amount / totalMonthExpense) * 100).toFixed(1)
          : '0.0';
      return { company, amount, percentage };
    });

    return { list: result, totalMonthExpense };
  }, [selectedYear, selectedMonth, yearTransactions, selectedYearOccurrencesByMonth]);

  // 선택된 월의 적금/저축 합계 집계 (조회 당일 포함 이전 일의 기록만 합산, 메모이제이션)
  const monthSavingsStats = useMemo(() => {
    const monthPrefix = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
    const monthTxs = yearTransactions.filter(
      (tx) =>
        tx.date.startsWith(monthPrefix) &&
        tx.categoryType === 'SAVINGS' &&
        tx.date <= todayStr
    );

    const savingsMap: { [name: string]: number } = {};
    let totalMonthSavings = 0;

    monthTxs.forEach((tx) => {
      const name = tx.merchant || '일반 적금';
      savingsMap[name] = (savingsMap[name] || 0) + tx.amount;
      totalMonthSavings += tx.amount;
    });

    const occurrences = selectedYearOccurrencesByMonth[selectedMonth - 1] || [];
    occurrences.forEach(({ rule }) => {
      if (rule.categoryType === 'SAVINGS') {
        const name = rule.merchant || '정기 적금';
        savingsMap[name] = (savingsMap[name] || 0) + rule.amount;
        totalMonthSavings += rule.amount;
      }
    });

    const result = Object.keys(savingsMap).map((name) => {
      const amount = savingsMap[name];
      const percentage =
        totalMonthSavings > 0
          ? ((amount / totalMonthSavings) * 100).toFixed(1)
          : '0.0';
      return { name, amount, percentage };
    });

    return { list: result, totalMonthSavings };
  }, [selectedYear, selectedMonth, yearTransactions, selectedYearOccurrencesByMonth, todayStr]);

  // 연도별 비교 탭이 활성화된 경우에만 다개년·연간 상세 집계를 지연 계산
  const selectedYearTabTransactions = useMemo(() => {
    if (activeTab !== 'YEARLY') return [];
    if (selectedYearTab === selectedYear) return yearTransactions;
    return transactionDao.getTransactionsByYear(String(selectedYearTab));
  }, [activeTab, selectedYearTab, selectedYear, yearTransactions, refreshTick]);

  const selectedYearTabOccurrencesByMonth = useMemo<RecurringOccurrence[][]>(() => {
    if (activeTab !== 'YEARLY') return [];
    if (selectedYearTab === selectedYear) return selectedYearOccurrencesByMonth;
    return Array.from({ length: 12 }, (_, i) => {
      const monthPrefix = `${selectedYearTab}-${String(i + 1).padStart(2, '0')}`;
      return getRecurringOccurrencesForMonth(recurringRules, monthPrefix, todayStr);
    });
  }, [activeTab, selectedYearTab, selectedYear, selectedYearOccurrencesByMonth, recurringRules, todayStr]);

  // 선택된 연도의 카드사별 지출 합계 집계 (오늘 날짜 이하 정기결제 포함)
  const yearCardStats = useMemo(() => {
    if (activeTab !== 'YEARLY') return { list: [], totalExpense: 0 };
    const expenseTxs = selectedYearTabTransactions.filter((tx) => tx.categoryType === 'EXPENSE');

    const companyMap: { [company: string]: number } = {};
    let totalExpense = 0;

    expenseTxs.forEach((tx) => {
      const companyName =
        tx.paymentType === 'CARD'
          ? tx.cardCompany || '기타 카드'
          : '💵 현금';
      const amountToUse = (tx.installmentType === 'INSTALLMENT' && tx.installmentMonths > 1)
        ? Math.round(tx.amount / tx.installmentMonths)
        : tx.amount;

      companyMap[companyName] = (companyMap[companyName] || 0) + amountToUse;
      totalExpense += amountToUse;
    });

    selectedYearTabOccurrencesByMonth.forEach((monthOccurrences) => {
      monthOccurrences.forEach(({ rule }) => {
        if (rule.categoryType === 'EXPENSE') {
          const companyName =
            rule.paymentType === 'CARD'
              ? rule.cardCompany || '기타 카드'
              : '💵 현금';
          companyMap[companyName] = (companyMap[companyName] || 0) + rule.amount;
          totalExpense += rule.amount;
        }
      });
    });

    const result = Object.keys(companyMap).map((company) => {
      const amount = companyMap[company];
      const percentage =
        totalExpense > 0 ? ((amount / totalExpense) * 100).toFixed(1) : '0.0';
      return { company, amount, percentage };
    });

    return { list: result, totalExpense };
  }, [activeTab, selectedYearTabTransactions, selectedYearTabOccurrencesByMonth]);

  // 선택된 연도의 적금/저축 합계 집계 (조회 당일 포함 이전 일의 기록만 합산)
  const yearSavingsStats = useMemo(() => {
    if (activeTab !== 'YEARLY') return { list: [], totalSavings: 0 };
    const savingsTxs = selectedYearTabTransactions.filter(
      (tx) => tx.categoryType === 'SAVINGS' && tx.date <= todayStr
    );

    const savingsMap: { [name: string]: number } = {};
    let totalSavings = 0;

    savingsTxs.forEach((tx) => {
      const name = tx.merchant || '일반 적금';
      savingsMap[name] = (savingsMap[name] || 0) + tx.amount;
      totalSavings += tx.amount;
    });

    selectedYearTabOccurrencesByMonth.forEach((monthOccurrences) => {
      monthOccurrences.forEach(({ rule }) => {
        if (rule.categoryType === 'SAVINGS') {
          const name = rule.merchant || '정기 적금';
          savingsMap[name] = (savingsMap[name] || 0) + rule.amount;
          totalSavings += rule.amount;
        }
      });
    });

    const result = Object.keys(savingsMap).map((name) => {
      const amount = savingsMap[name];
      const percentage =
        totalSavings > 0 ? ((amount / totalSavings) * 100).toFixed(1) : '0.0';
      return { name, amount, percentage };
    });

    return { list: result, totalSavings };
  }, [activeTab, selectedYearTabTransactions, selectedYearTabOccurrencesByMonth, todayStr]);

  // 연도별 비교 테이블용 데이터 (연도별 비교 탭에서만 계산)
  const yearlyComparisonData = useMemo(() => {
    if (activeTab !== 'YEARLY') return [];
    return availableYears.map((y) => {
      if (y === selectedYear) {
        return {
          year: `${y}년`,
          yearNum: y,
          expense: totalYearExpense,
          savings: totalYearSavings,
        };
      }

      const txs =
        y === selectedYearTab
          ? selectedYearTabTransactions
          : transactionDao.getTransactionsByYear(String(y));

      let expense = txs
        .filter((tx) => tx.categoryType === 'EXPENSE')
        .reduce((sum, tx) => {
          if (tx.installmentType === 'INSTALLMENT' && tx.installmentMonths > 1) {
            return sum + Math.round(tx.amount / tx.installmentMonths);
          }
          return sum + tx.amount;
        }, 0);

      let savings = txs
        .filter((tx) => tx.categoryType === 'SAVINGS' && tx.date <= todayStr)
        .reduce((sum, tx) => sum + tx.amount, 0);

      const occurrencesByMonth =
        y === selectedYearTab
          ? selectedYearTabOccurrencesByMonth
          : Array.from({ length: 12 }, (_, i) => {
              const monthPrefix = `${y}-${String(i + 1).padStart(2, '0')}`;
              return getRecurringOccurrencesForMonth(recurringRules, monthPrefix, todayStr);
            });

      occurrencesByMonth.forEach((monthOccurrences) => {
        monthOccurrences.forEach(({ rule }) => {
          if (rule.categoryType === 'EXPENSE') {
            expense += rule.amount;
          } else if (rule.categoryType === 'SAVINGS') {
            savings += rule.amount;
          }
        });
      });

      return { year: `${y}년`, yearNum: y, expense, savings };
    });
  }, [
    activeTab,
    availableYears,
    selectedYear,
    selectedYearTab,
    totalYearExpense,
    totalYearSavings,
    selectedYearTabTransactions,
    selectedYearTabOccurrencesByMonth,
    recurringRules,
    todayStr,
    refreshTick,
  ]);

  // 월별 예산, 사용 금액, 잔액 계산
  const monthPrefix = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
  const monthlyBudget = getMonthlyBudget(monthPrefix);
  const monthSpent = monthCardStats.totalMonthExpense;
  const monthBalance = monthlyBudget - monthSpent;
  const isUnderBudget = monthBalance >= 0;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      onTouchEnd={() => {
        if (barTouchActiveRef.current) {
          barTouchActiveRef.current = false;
          return;
        }
        if (selectedBarIndex !== null) {
          setSelectedBarIndex(null);
        }
      }}
    >
      {/* 연도 선택기 (닉네임 설정일 시작 연도 기준 제한) */}
      <View style={styles.yearPickerRow}>
        <TouchableOpacity
          onPress={() => setSelectedYear(Math.max(minSelectableYear, selectedYear - 1))}
          style={[styles.arrowBtn, selectedYear <= minSelectableYear && styles.arrowBtnDisabled]}
          disabled={selectedYear <= minSelectableYear}
          activeOpacity={0.7}
          delayPressIn={0}
        >
          <Text
            style={[
              styles.arrowText,
              selectedYear <= minSelectableYear && styles.arrowTextDisabled,
            ]}
          >
            ◀
          </Text>
        </TouchableOpacity>

        <Text style={styles.yearTitle}>{selectedYear}년 통계</Text>

        <TouchableOpacity
          onPress={() => setSelectedYear(Math.min(maxSelectableYear, selectedYear + 1))}
          style={[styles.arrowBtn, selectedYear >= maxSelectableYear && styles.arrowBtnDisabled]}
          disabled={selectedYear >= maxSelectableYear}
          activeOpacity={0.7}
          delayPressIn={0}
        >
          <Text
            style={[
              styles.arrowText,
              selectedYear >= maxSelectableYear && styles.arrowTextDisabled,
            ]}
          >
            ▶
          </Text>
        </TouchableOpacity>
      </View>

      {/* 탭 토글 (월별 지출 추이 / 연도별 비교) */}
      <View style={styles.tabRow}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'MONTHLY' && styles.activeTabBtn]}
          activeOpacity={0.7}
          delayPressIn={0}
          onPress={() => setActiveTab('MONTHLY')}
        >
          <Text
            style={[
              styles.tabBtnText,
              activeTab === 'MONTHLY' && styles.activeTabBtnText,
            ]}
          >
            월별 지출 추이
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'YEARLY' && styles.activeTabBtn]}
          activeOpacity={0.7}
          delayPressIn={0}
          onPress={() => setActiveTab('YEARLY')}
        >
          <Text
            style={[
              styles.tabBtnText,
              activeTab === 'YEARLY' && styles.activeTabBtnText,
            ]}
          >
            연도별 비교
          </Text>
        </TouchableOpacity>
      </View>

      {/* 1. 월별 통계 뷰 */}
      {activeTab === 'MONTHLY' && (
        <View>
          {/* 1~12월 스크롤형 탭 */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.monthScrollTab}
            contentContainerStyle={styles.monthScrollContent}
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <TouchableOpacity
                key={m}
                activeOpacity={0.7}
                delayPressIn={0}
                style={[
                  styles.monthChip,
                  selectedMonth === m && styles.selectedMonthChip,
                ]}
                onPress={() => setSelectedMonth(m)}
              >
                <Text
                  style={[
                    styles.monthChipText,
                    selectedMonth === m && styles.selectedMonthChipText,
                  ]}
                >
                  {m}월
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* 월별 예산, 사용한 금액, 잔액 요약 카드 */}
          <View style={styles.budgetSummaryCard}>
            <Text style={styles.budgetSummaryTitle}>
              💰 {selectedYear}년 {selectedMonth}월 예산 및 지출 요약
            </Text>

            <View style={styles.budgetRow}>
              <Text style={styles.budgetLabel}>목표 예산</Text>
              <Text style={styles.budgetValue}>{monthlyBudget.toLocaleString()} 원</Text>
            </View>

            <View style={styles.budgetRow}>
              <Text style={styles.budgetLabel}>사용한 금액 (총 지출)</Text>
              <Text style={[styles.budgetValue, { color: '#D32F2F' }]}>
                {monthSpent.toLocaleString()} 원
              </Text>
            </View>

            <View style={[styles.budgetRow, styles.balanceRow]}>
              <Text style={styles.balanceLabel}>예산 잔액 (남은 금액)</Text>
              <Text
                style={[
                  styles.balanceValue,
                  isUnderBudget ? { color: '#2E7D32' } : { color: '#D32F2F' },
                ]}
              >
                {isUnderBudget
                  ? `+${monthBalance.toLocaleString()} 원`
                  : `-${Math.abs(monthBalance).toLocaleString()} 원`}
              </Text>
            </View>
          </View>

          {/* 지출 막대 차트 */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>📊 1~12월 지출 차트 (단위: 만원)</Text>
            <Text style={styles.chartHintText}>
              막대(또는 월 컬럼)를 터치하면 정확한 원 단위 사용 금액이 표시됩니다.
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginTop: 12 }}
              contentContainerStyle={{ paddingTop: 32, paddingRight: 8 }}
            >
              <View style={{ position: 'relative', width: barChartTotalWidth }}>
                <BarChart
                  data={barData}
                  height={BAR_CHART_HEIGHT}
                  maxValue={barChartMaxValue}
                  barWidth={BAR_WIDTH}
                  spacing={BAR_SPACING}
                  initialSpacing={BAR_INITIAL_SPACING}
                  yAxisLabelWidth={BAR_Y_AXIS_WIDTH}
                  disableScroll
                  disablePress
                  roundedTop
                  hideRules
                  xAxisThickness={1}
                  yAxisThickness={1}
                  xAxisColor="#E0E0E0"
                  yAxisColor="#E0E0E0"
                  noOfSections={4}
                />

                {/* 소액/0원 막대도 쉽게 터치할 수 있는 1~12월 전체 높이 투명 컬럼 터치 영역 */}
                {monthlyExpenseData.map((d, idx) => {
                  const barLeftX =
                    BAR_Y_AXIS_WIDTH +
                    BAR_INITIAL_SPACING +
                    idx * (BAR_WIDTH + BAR_SPACING);
                  const hitWidth = BAR_WIDTH + BAR_SPACING;
                  return (
                    <Pressable
                      key={d.month}
                      hitSlop={{ top: 12, bottom: 8, left: 2, right: 2 }}
                      onPressIn={() => {
                        barTouchActiveRef.current = true;
                      }}
                      onPress={() => {
                        setSelectedBarIndex((prev) => (prev === idx ? null : idx));
                      }}
                      style={{
                        position: 'absolute',
                        left: barLeftX - BAR_SPACING / 2,
                        bottom: 24,
                        width: hitWidth,
                        height: BAR_CHART_HEIGHT + 44,
                        zIndex: 10,
                      }}
                    />
                  );
                })}

                {/* 선택된 막대 상단 플로팅 금액 말풍선 (좌/우 경계 잘림 자동 보정) */}
                {selectedBarIndex !== null && monthlyExpenseData[selectedBarIndex] && (() => {
                  const targetData = monthlyExpenseData[selectedBarIndex];
                  const barValueMan = Math.max(0, targetData.expense / 10000);
                  const barHeightPx =
                    barChartMaxValue > 0
                      ? Math.min(
                          BAR_CHART_HEIGHT,
                          (barValueMan / barChartMaxValue) * BAR_CHART_HEIGHT
                        )
                      : 0;
                  const barLeftX =
                    BAR_Y_AXIS_WIDTH +
                    BAR_INITIAL_SPACING +
                    selectedBarIndex * (BAR_WIDTH + BAR_SPACING);
                  const barCenterX = barLeftX + BAR_WIDTH / 2;
                  const clampedLeft = Math.max(
                    BAR_Y_AXIS_WIDTH + 2,
                    Math.min(
                      barCenterX - tooltipWidth / 2,
                      barChartTotalWidth - tooltipWidth - 4
                    )
                  );
                  const formattedWon = `${targetData.expense < 0 ? '-' : ''}${Math.abs(
                    targetData.expense
                  ).toLocaleString()}원`;

                  return (
                    <View
                      pointerEvents="none"
                      onLayout={(e) => {
                        const w = e.nativeEvent.layout.width;
                        if (w > 0 && Math.abs(w - tooltipWidth) > 1) {
                          setTooltipWidth(w);
                        }
                      }}
                      style={[
                        styles.barTooltipBubble,
                        {
                          left: clampedLeft,
                          bottom: 60 + barHeightPx + 8,
                        },
                      ]}
                    >
                      <Text style={styles.barTooltipText}>
                        {targetData.monthName}: {formattedWon}
                      </Text>
                    </View>
                  );
                })()}
              </View>
            </ScrollView>
          </View>

          {/* 월별 할부금 변화량 선 그래프 (Line Chart) */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>📈 1~12월 월별 할부금 변화량 추이 (단위: 만원)</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 16 }}>
              <LineChart
                data={lineChartData}
                color="#2196F3"
                thickness={3}
                dataPointsColor="#1565C0"
                dataPointsRadius={5}
                textColor="#212121"
                textFontSize={11}
                curved
                hideRules
                xAxisThickness={1}
                yAxisThickness={1}
                xAxisColor="#E0E0E0"
                yAxisColor="#E0E0E0"
                noOfSections={4}
              />
            </ScrollView>
          </View>

          {/* 수치 요약 */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>📈 {selectedYear}년 통계 수치 요약</Text>
            <View style={styles.summaryItem}>
              <Text style={styles.label}>총 지출 금액:</Text>
              <Text style={styles.valueExpense}>
                {totalYearExpense.toLocaleString()} 원
              </Text>
            </View>

            <View style={styles.summaryItem}>
              <Text style={styles.label}>총 적금/저축 금액:</Text>
              <Text style={styles.valueSavings}>
                {totalYearSavings.toLocaleString()} 원
              </Text>
            </View>
          </View>

          {/* 하단 영역 1: 카드사별 지출 표 */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>💳 {selectedMonth}월 카드사별 지출 합계</Text>

            {/* 카드사별 사용금액 표 */}
            <View style={styles.tableHeader}>
              <Text style={[styles.th, { flex: 2 }]}>카드사 / 결제수단</Text>
              <Text style={[styles.th, { flex: 2 }]}>사용 금액</Text>
              <Text style={[styles.th, { flex: 1 }]}>비율</Text>
            </View>

            {monthCardStats.list.length > 0 ? (
              monthCardStats.list.map((item) => (
                <TouchableOpacity
                  key={item.company}
                  style={styles.tableRow}
                  activeOpacity={0.7}
                  onPress={() => navigation?.navigate('CardMonthlyDetail', { yearMonth: monthPrefix, cardCompany: item.company })}
                >
                  <Text style={[styles.tdBold, { flex: 2 }]}>{item.company} ➔</Text>
                  <Text style={[styles.tdExpense, { flex: 2 }]}>
                    {item.amount.toLocaleString()} 원
                  </Text>
                  <Text style={[styles.tdPercent, { flex: 1 }]}>{item.percentage}%</Text>
                </TouchableOpacity>
              ))
            ) : (
              <View style={styles.emptyTableBox}>
                <Text style={styles.emptyTableText}>
                  {selectedMonth}월 지출 내역이 없습니다.
                </Text>
              </View>
            )}

            {monthCardStats.list.length > 0 && (
              <View style={styles.tableTotalRow}>
                <Text style={styles.tableTotalLabel}>지출 합계</Text>
                <Text style={styles.tableTotalValue}>
                  {monthCardStats.totalMonthExpense.toLocaleString()} 원
                </Text>
              </View>
            )}
          </View>

          {/* 하단 영역 2: 1~12월 적금/저축 합계 표 (지출 합계 밑 영역) */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>🏦 {selectedMonth}월 적금/저축 합계</Text>

            <View style={styles.tableHeader}>
              <Text style={[styles.th, { flex: 2 }]}>적금 항목 / 사용처</Text>
              <Text style={[styles.th, { flex: 2 }]}>적금 금액</Text>
              <Text style={[styles.th, { flex: 1 }]}>비율</Text>
            </View>

            {monthSavingsStats.list.length > 0 ? (
              monthSavingsStats.list.map((item) => (
                <View key={item.name} style={styles.tableRow}>
                  <Text style={[styles.tdBold, { flex: 2 }]}>{item.name}</Text>
                  <Text style={[styles.tdSavings, { flex: 2 }]}>
                    {item.amount.toLocaleString()} 원
                  </Text>
                  <Text style={[styles.tdPercent, { flex: 1 }]}>{item.percentage}%</Text>
                </View>
              ))
            ) : (
              <View style={styles.emptyTableBox}>
                <Text style={styles.emptyTableText}>
                  {selectedMonth}월 적금/저축 내역이 없습니다.
                </Text>
              </View>
            )}

            {monthSavingsStats.list.length > 0 && (
              <View style={styles.tableTotalRow}>
                <Text style={styles.tableTotalLabel}>적금 합계</Text>
                <Text style={styles.tableTotalSavingsValue}>
                  {monthSavingsStats.totalMonthSavings.toLocaleString()} 원
                </Text>
              </View>
            )}
          </View>
        </View>
      )}

      {/* 2. 연도별 통계 뷰 */}
      {activeTab === 'YEARLY' && (
        <View>
          {/* 연도별 비교 테이블 */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>🗓️ {availableYears.length}개년 지출 및 저축 추이 비교</Text>
            <View style={styles.tableHeader}>
              <Text style={[styles.th, { flex: 1 }]}>연도</Text>
              <Text style={[styles.th, { flex: 2 }]}>총 지출</Text>
              <Text style={[styles.th, { flex: 2 }]}>총 저축/적금</Text>
            </View>

            {yearlyComparisonData.map((y) => (
              <View key={y.year} style={styles.tableRow}>
                <Text style={[styles.tdBold, { flex: 1 }]}>{y.year}</Text>
                <Text style={[styles.tdExpense, { flex: 2 }]}>
                  {y.expense.toLocaleString()} 원
                </Text>
                <Text style={[styles.tdSavings, { flex: 2 }]}>
                  {y.savings.toLocaleString()} 원
                </Text>
              </View>
            ))}
          </View>

          {/* 하단 영역 1: 연도별 탭 & 카드사별 지출 표 */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>💳 {selectedYearTab}년 카드사별 지출 합계</Text>

            {/* 연도별 탭 */}
            <View style={styles.yearTabRow}>
              {availableYears.map((y) => (
                <TouchableOpacity
                  key={y}
                  activeOpacity={0.7}
                  delayPressIn={0}
                  style={[
                    styles.yearChip,
                    selectedYearTab === y && styles.selectedYearChip,
                  ]}
                  onPress={() => setSelectedYearTab(y)}
                >
                  <Text
                    style={[
                      styles.yearChipText,
                      selectedYearTab === y && styles.selectedYearChipText,
                    ]}
                  >
                    {y}년
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* 카드사별 사용금액 표 */}
            <View style={styles.tableHeader}>
              <Text style={[styles.th, { flex: 2 }]}>카드사 / 결제수단</Text>
              <Text style={[styles.th, { flex: 2 }]}>사용 금액</Text>
              <Text style={[styles.th, { flex: 1 }]}>비율</Text>
            </View>

            {yearCardStats.list.length > 0 ? (
              yearCardStats.list.map((item) => (
                <View key={item.company} style={styles.tableRow}>
                  <Text style={[styles.tdBold, { flex: 2 }]}>{item.company}</Text>
                  <Text style={[styles.tdExpense, { flex: 2 }]}>
                    {item.amount.toLocaleString()} 원
                  </Text>
                  <Text style={[styles.tdPercent, { flex: 1 }]}>{item.percentage}%</Text>
                </View>
              ))
            ) : (
              <View style={styles.emptyTableBox}>
                <Text style={styles.emptyTableText}>
                  {selectedYearTab}년 지출 내역이 없습니다.
                </Text>
              </View>
            )}

            {yearCardStats.list.length > 0 && (
              <View style={styles.tableTotalRow}>
                <Text style={styles.tableTotalLabel}>지출 합계</Text>
                <Text style={styles.tableTotalValue}>
                  {yearCardStats.totalExpense.toLocaleString()} 원
                </Text>
              </View>
            )}
          </View>

          {/* 하단 영역 2: 연도별 적금/저축 합계 표 (지출 합계 밑 영역) */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>🏦 {selectedYearTab}년 적금/저축 합계</Text>

            <View style={styles.tableHeader}>
              <Text style={[styles.th, { flex: 2 }]}>적금 항목 / 사용처</Text>
              <Text style={[styles.th, { flex: 2 }]}>적금 금액</Text>
              <Text style={[styles.th, { flex: 1 }]}>비율</Text>
            </View>

            {yearSavingsStats.list.length > 0 ? (
              yearSavingsStats.list.map((item) => (
                <View key={item.name} style={styles.tableRow}>
                  <Text style={[styles.tdBold, { flex: 2 }]}>{item.name}</Text>
                  <Text style={[styles.tdSavings, { flex: 2 }]}>
                    {item.amount.toLocaleString()} 원
                  </Text>
                  <Text style={[styles.tdPercent, { flex: 1 }]}>{item.percentage}%</Text>
                </View>
              ))
            ) : (
              <View style={styles.emptyTableBox}>
                <Text style={styles.emptyTableText}>
                  {selectedYearTab}년 적금/저축 내역이 없습니다.
                </Text>
              </View>
            )}

            {yearSavingsStats.list.length > 0 && (
              <View style={styles.tableTotalRow}>
                <Text style={styles.tableTotalLabel}>적금 합계</Text>
                <Text style={styles.tableTotalSavingsValue}>
                  {yearSavingsStats.totalSavings.toLocaleString()} 원
                </Text>
              </View>
            )}
          </View>
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },
  content: {
    padding: 16,
    paddingBottom: 80,
  },
  yearPickerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
    marginBottom: 16,
  },
  yearTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#212121',
  },
  arrowBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    elevation: 2,
  },
  arrowBtnDisabled: {
    backgroundColor: '#F0F0F0',
    elevation: 0,
  },
  arrowText: {
    fontSize: 14,
    color: '#2196F3',
    fontWeight: 'bold',
  },
  arrowTextDisabled: {
    color: '#BDBDBD',
  },
  tabRow: {
    flexDirection: 'row',
    backgroundColor: '#E0E0E0',
    borderRadius: 8,
    padding: 2,
    marginBottom: 16,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 6,
  },
  activeTabBtn: {
    backgroundColor: '#FFFFFF',
  },
  tabBtnText: {
    fontSize: 14,
    color: '#666666',
    fontWeight: '500',
  },
  activeTabBtnText: {
    color: '#2196F3',
    fontWeight: 'bold',
  },
  /* 예산 요약 카드 */
  budgetSummaryCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    elevation: 2,
    borderLeftWidth: 4,
    borderLeftColor: '#2196F3',
  },
  budgetSummaryTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#212121',
    marginBottom: 12,
  },
  budgetRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  balanceRow: {
    borderBottomWidth: 0,
    paddingTop: 10,
    marginTop: 2,
  },
  budgetLabel: {
    fontSize: 13,
    color: '#616161',
  },
  budgetValue: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#212121',
  },
  balanceLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#212121',
  },
  balanceValue: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    elevation: 1,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#212121',
    marginBottom: 12,
  },
  summaryItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F5F5F5',
  },
  label: {
    fontSize: 14,
    color: '#666666',
  },
  valueExpense: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#D32F2F',
  },
  valueSavings: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#1976D2',
  },
  /* 1~12월 스크롤 탭 */
  monthScrollTab: {
    marginBottom: 12,
  },
  monthScrollContent: {
    gap: 6,
  },
  monthChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#F5F5F5',
    borderWidth: 1,
    borderColor: '#E0E0E0',
  },
  selectedMonthChip: {
    backgroundColor: '#E3F2FD',
    borderColor: '#2196F3',
  },
  monthChipText: {
    fontSize: 13,
    color: '#616161',
  },
  selectedMonthChipText: {
    color: '#1976D2',
    fontWeight: 'bold',
  },
  /* 연도 탭 */
  yearTabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  yearChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F5F5F5',
    borderWidth: 1,
    borderColor: '#E0E0E0',
    alignItems: 'center',
  },
  selectedYearChip: {
    backgroundColor: '#E3F2FD',
    borderColor: '#2196F3',
  },
  yearChipText: {
    fontSize: 13,
    color: '#616161',
  },
  selectedYearChipText: {
    color: '#1976D2',
    fontWeight: 'bold',
  },
  /* 테이블 스타일 */
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: '#FAFAFA',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
    borderRadius: 4,
  },
  th: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#666666',
    textAlign: 'center',
  },
  tableRow: {
    flexDirection: 'row',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#EEEEEE',
    alignItems: 'center',
  },
  tdBold: {
    fontSize: 13,
    fontWeight: '600',
    color: '#212121',
  },
  tdExpense: {
    fontSize: 13,
    color: '#D32F2F',
    fontWeight: 'bold',
    textAlign: 'right',
  },
  tdPercent: {
    fontSize: 12,
    color: '#757575',
    textAlign: 'right',
  },
  tdSavings: {
    fontSize: 13,
    color: '#1976D2',
    fontWeight: 'bold',
    textAlign: 'right',
  },
  tableTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 12,
    marginTop: 4,
    borderTopWidth: 2,
    borderTopColor: '#212121',
  },
  tableTotalLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#212121',
  },
  tableTotalValue: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#D32F2F',
  },
  tableTotalSavingsValue: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#1976D2',
  },
  emptyTableBox: {
    paddingVertical: 20,
    alignItems: 'center',
  },
  emptyTableText: {
    fontSize: 13,
    color: '#9E9E9E',
  },
  chartHintText: {
    fontSize: 11,
    color: '#757575',
    marginTop: 4,
  },
  barTooltipBubble: {
    position: 'absolute',
    backgroundColor: '#263238',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    zIndex: 20,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 3,
  },
  barTooltipText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 'bold',
  },
});
