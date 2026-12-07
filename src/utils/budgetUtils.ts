import dayjs from 'dayjs';
import { CategoryType } from '../types/budget';

const SAVINGS_MERCHANT_REGEX = /(적금|청약|청년도약|저축(?!은행))/;

export const isSavingsMerchant = (merchant?: string): boolean => {
  if (!merchant) return false;
  return SAVINGS_MERCHANT_REGEX.test(merchant.trim());
};

export const getEffectiveCategoryType = (
  categoryType?: CategoryType | string,
  merchant?: string
): CategoryType => {
  const normalized = String(categoryType || '').trim().toUpperCase();
  if (normalized === 'SAVINGS' || categoryType === '적금' || categoryType === '적금/저축') {
    return 'SAVINGS';
  }
  if (isSavingsMerchant(merchant)) {
    return 'SAVINGS';
  }
  return 'EXPENSE';
};

export const calculateDailyBudget = (
  monthlyBudget: number,
  yearMonthStr: string // YYYY-MM
): number => {
  const daysInMonth = dayjs(yearMonthStr, 'YYYY-MM').daysInMonth();
  if (!daysInMonth || daysInMonth <= 0) return 0;
  return Math.floor(monthlyBudget / daysInMonth);
};

export const getBudgetStatusColor = (
  actualSpent: number,
  dailyBudget: number
): string => {
  if (actualSpent <= dailyBudget) {
    return '#2E7D32'; // 초록색 (예산 이내)
  }
  return '#D32F2F'; // 빨간색 (예산 초과)
};

export const calculateWeeklyRemainingBudget = (
  monthlyBudget: number,
  weekTotalSpent: number,
  yearMonthStr: string
): number => {
  const dailyBudget = calculateDailyBudget(monthlyBudget, yearMonthStr);
  const weeklyTarget = dailyBudget * 7;
  return weeklyTarget - weekTotalSpent;
};

export const formatNumberWithComma = (value: string | number): string => {
  const cleanNumber = String(value).replace(/[^0-9]/g, '');
  if (!cleanNumber) return '';
  return parseInt(cleanNumber, 10).toLocaleString();
};

export const parseNumberFromComma = (formattedValue: string): number => {
  const cleanNumber = String(formattedValue).replace(/[^0-9]/g, '');
  if (!cleanNumber) return 0;
  return parseInt(cleanNumber, 10);
};

