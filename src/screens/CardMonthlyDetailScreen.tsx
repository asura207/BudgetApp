import React, { useState, useCallback } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, Alert } from 'react-native';
import dayjs from 'dayjs';
import { useFocusEffect } from '@react-navigation/native';
import { Transaction } from '../types/budget';
import { transactionDao } from '../database/transactionDao';
import { TransactionModal } from '../components/transaction/TransactionModal';
import { recurringDao } from '../database/recurringDao';
import { getRecurringOccurrencesForMonth } from '../utils/recurringUtils';

const formatSignedAmount = (value: number): string => {
  const sign = value < 0 ? '-' : '';
  return `${sign}${Math.abs(value).toLocaleString()}`;
};

export const CardMonthlyDetailScreen = ({ route, navigation }: any) => {
  const { yearMonth, cardCompany } = route.params;
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [totalExpense, setTotalExpense] = useState(0);

  const [modalVisible, setModalVisible] = useState(false);
  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);

  const loadData = useCallback(() => {
    const todayStr = dayjs().format('YYYY-MM-DD');
    const txs = transactionDao.getTransactionsByMonth(yearMonth);
    const recurringRules = recurringDao.getAllRecurringRules();

    // DB 트랜잭션 필터링
    let total = 0;
    const dbFiltered = txs.filter((tx) => {
      if (tx.categoryType !== 'EXPENSE') return false;
      const comp = tx.paymentType === 'CARD' ? (tx.cardCompany || '기타 카드') : '💵 현금';
      if (comp === cardCompany) {
        const amountToUse = (tx.installmentType === 'INSTALLMENT' && tx.installmentMonths > 1)
          ? Math.round(tx.amount / tx.installmentMonths)
          : tx.amount;
        total += amountToUse;
        return true;
      }
      return false;
    });

    // 정기 결제 건 반영
    const monthOccurrences = getRecurringOccurrencesForMonth(recurringRules, yearMonth, todayStr);
    const activeRecurringItems: Transaction[] = [];

    monthOccurrences.forEach(({ rule, effectiveDate }) => {
      if (rule.categoryType !== 'EXPENSE') return;

      const comp = rule.paymentType === 'CARD' ? (rule.cardCompany || '기타 카드') : '💵 현금';
      if (comp === cardCompany) {
        // 이미 DB에 있는지 중복 확인
        const alreadyInDb = txs.some(
          (tx) => tx.isRecurring && tx.merchant === rule.merchant && tx.amount === rule.amount && tx.date === effectiveDate
        );
        if (!alreadyInDb) {
          activeRecurringItems.push({
            id: `recurring_${rule.id}_${effectiveDate}`,
            date: effectiveDate,
            categoryType: rule.categoryType,
            amount: rule.amount,
            merchant: rule.merchant,
            paymentType: rule.paymentType,
            cardCompany: rule.cardCompany,
            installmentType: rule.installmentType,
            installmentMonths: 1,
            isRecurring: true,
          });
          total += rule.amount;
        }
      }
    });

    const combined = [...dbFiltered, ...activeRecurringItems];
    combined.sort((a, b) => {
      const timeA = a.createdAt || a.date;
      const timeB = b.createdAt || b.date;
      return timeA < timeB ? 1 : -1;
    });

    setTotalExpense(total);
    setTransactions(combined);
  }, [yearMonth, cardCompany]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  const handleTxPress = (tx: Transaction) => {
    setSelectedTx(tx);
    setModalVisible(true);
  };

  const handleSaveTx = (tx: Transaction) => {
    if (selectedTx && selectedTx.id.startsWith('recurring_')) {
       Alert.alert('안내', '정기 결제/적금 항목은 [환경 설정 -> 정기 결제 내역 관리]에서 수정하실 수 있습니다.');
       setModalVisible(false);
       return;
    }
    if (selectedTx) {
      transactionDao.updateTransaction(tx);
    }
    setModalVisible(false);
    loadData();
  };

  const handleDeleteTx = (id: string) => {
    if (id.startsWith('recurring_')) {
      Alert.alert('안내', '정기 결제/적금 항목은 [환경 설정 -> 정기 결제 내역 관리]에서 삭제하실 수 있습니다.');
      return;
    }
    Alert.alert('삭제 확인', '해당 거래 내역을 삭제하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      { text: '삭제', style: 'destructive', onPress: () => {
          transactionDao.deleteTransaction(id);
          loadData();
        }
      },
    ]);
  };

  const renderItem = ({ item }: { item: Transaction }) => {
    const isInstallment = item.installmentType === 'INSTALLMENT' && item.installmentMonths > 1;
    const amt = isInstallment
      ? Math.round(item.amount / item.installmentMonths)
      : item.amount;
    const isCancel = amt < 0;

    return (
      <View style={styles.card}>
        <TouchableOpacity style={styles.cardContent} onPress={() => handleTxPress(item)}>
          <View style={styles.cardHeader}>
            <Text style={styles.dateText}>{item.createdAt || item.date}</Text>
            <Text style={styles.paymentTypeBadge}>
              {item.paymentType === 'CARD' ? `💳 ${item.cardCompany || '카드'}` : '💵 현금'}
            </Text>
            {isInstallment && (
              <Text style={styles.installmentBadge}>{item.installmentMonths}개월 할부</Text>
            )}
            {item.isRecurring && <Text style={styles.recurringBadge}>정기 결제</Text>}
            {isCancel && <Text style={styles.cancelBadge}>취소/차감</Text>}
          </View>
          <View style={styles.cardBody}>
            <Text style={styles.merchantText}>{item.merchant}</Text>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={[styles.amountText, isCancel && styles.cancelAmountText]}>
                {formatSignedAmount(amt)} 원
              </Text>
              {isInstallment && (
                <Text style={styles.principalSubText}>
                  (원금 {formatSignedAmount(item.amount)}원)
                </Text>
              )}
            </View>
          </View>
        </TouchableOpacity>
        <TouchableOpacity style={styles.deleteBtn} onPress={() => handleDeleteTx(item.id)}>
          <Text style={styles.deleteBtnText}>삭제</Text>
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{yearMonth} · {cardCompany}</Text>
        <Text style={styles.headerSubtitle}>
          총 결제 건수: {transactions.length}건  |  해당 월 총 사용금액: {formatSignedAmount(totalExpense)}원
        </Text>
      </View>

      <FlatList
        data={transactions}
        keyExtractor={item => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContainer}
        ListEmptyComponent={<Text style={styles.emptyText}>해당 조건의 결제 내역이 없습니다.</Text>}
      />

      <TransactionModal
        visible={modalVisible}
        dateStr={selectedTx?.date || yearMonth + '-01'}
        initialData={selectedTx}
        onClose={() => setModalVisible(false)}
        onSave={handleSaveTx}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },
  header: {
    backgroundColor: '#FFFFFF',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#212121',
    marginBottom: 4,
  },
  headerSubtitle: {
    fontSize: 14,
    color: '#757575',
  },
  listContainer: {
    padding: 16,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 16,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  cardContent: {
    flex: 1,
  },
  cardHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    marginBottom: 8,
  },
  dateText: {
    fontSize: 12,
    color: '#9E9E9E',
    marginRight: 8,
  },
  paymentTypeBadge: {
    fontSize: 11,
    color: '#616161',
    backgroundColor: '#F5F5F5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginRight: 6,
  },
  installmentBadge: {
    backgroundColor: '#E3F2FD',
    color: '#1976D2',
    fontSize: 10,
    fontWeight: 'bold',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginRight: 6,
  },
  recurringBadge: {
    backgroundColor: '#E8F5E9',
    color: '#2E7D32',
    fontSize: 10,
    fontWeight: 'bold',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginRight: 6,
  },
  cancelBadge: {
    backgroundColor: '#E3F2FD',
    color: '#1565C0',
    fontSize: 10,
    fontWeight: 'bold',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  cardBody: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  merchantText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#212121',
    flex: 1,
    marginRight: 8,
  },
  amountText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#D32F2F',
  },
  cancelAmountText: {
    color: '#1565C0',
  },
  principalSubText: {
    fontSize: 11,
    color: '#757575',
    marginTop: 2,
  },
  deleteBtn: {
    backgroundColor: '#FFEBEE',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
    marginLeft: 10,
  },
  deleteBtnText: {
    color: '#D32F2F',
    fontWeight: 'bold',
    fontSize: 13,
  },
  emptyText: {
    textAlign: 'center',
    marginTop: 40,
    color: '#9E9E9E',
    fontSize: 15,
  },
});
