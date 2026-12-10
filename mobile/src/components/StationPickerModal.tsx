import * as Haptics from 'expo-haptics';
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getStateLocalizedName, getStationLocalizedName } from '../constants/stations';
import { useApp } from '../context/AppContext';
import { formatLocaleNumber } from '../i18n/localeFormat';
import { COLORS, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { Station } from '../types/models';
import { AppIcon } from './AppIcon';

interface StationPickerModalProps {
  visible: boolean;
  title: string;
  stations: Station[];
  selectedCode: string;
  disabledCode?: string;
  onSelect: (station: Station) => void;
  onClose: () => void;
}

export const StationPickerModal: React.FC<StationPickerModalProps> = ({
  visible,
  title,
  stations,
  selectedCode,
  disabledCode,
  onSelect,
  onClose,
}) => {
  const { t } = useTranslation();
  const { language } = useApp();
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return stations;
    return stations.filter((s) => {
      const localName = getStationLocalizedName(t, s.code, s.name).toLowerCase();
      return (
        s.name.toLowerCase().includes(q) ||
        localName.includes(q) ||
        s.code.toLowerCase().includes(q) ||
        s.city.toLowerCase().includes(q) ||
        s.state.toLowerCase().includes(q)
      );
    });
  }, [stations, query, t]);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <View style={styles.headerTextWrap}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>{t('stationPicker.subtitle')}</Text>
          </View>
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.closeBtnPressed]}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <AppIcon name="x" size={20} color={COLORS.textPrimary} />
          </Pressable>
        </View>

        <View style={[styles.searchWrap, searchFocused && styles.searchWrapFocused]}>
          <AppIcon name="search" size={18} color={searchFocused ? COLORS.primary : COLORS.controlBorder} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder={t('stationPicker.searchPlaceholder')}
            placeholderTextColor={COLORS.controlBorder}
            style={styles.searchInput}
            accessibilityLabel={t('stationPicker.searchPlaceholder')}
          />
          {query ? (
            <Pressable
              onPress={() => setQuery('')}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <AppIcon name="x-circle" size={18} color={COLORS.textSecondary} />
            </Pressable>
          ) : null}
        </View>

        <FlatList
          data={filtered}
          keyExtractor={(item) => item.code}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const isSelected = item.code === selectedCode;
            const isDisabled = item.code === disabledCode;
            const stationDisplay = getStationLocalizedName(t, item.code, item.name);
            const stateDisplay = getStateLocalizedName(t, item.state);

            return (
              <Pressable
                disabled={isDisabled}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setQuery('');
                  onSelect(item);
                  onClose();
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected, disabled: isDisabled }}
                accessibilityLabel={`${stationDisplay} (${item.code})`}
                style={({ pressed }) => [
                  styles.row,
                  isSelected && styles.rowSelected,
                  pressed && !isDisabled && !isSelected && styles.rowPressed,
                  isDisabled && styles.rowDisabled,
                ]}
              >
                <View style={[styles.seqPill, isSelected && styles.seqPillSelected]}>
                  <Text style={[styles.seqText, isSelected && styles.seqTextSelected]}>
                    {formatLocaleNumber(item.sequenceOrder, language, { minimumIntegerDigits: 2 })}
                  </Text>
                </View>

                <View style={styles.rowBody}>
                  <View style={styles.rowTop}>
                    <Text style={styles.stationName} numberOfLines={1}>
                      {stationDisplay}
                    </Text>
                    <View style={[styles.codeBadge, isSelected && styles.codeBadgeSelected]}>
                      <Text style={[styles.codeText, isSelected && styles.codeTextSelected]}>
                        {item.code}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.metaText} numberOfLines={1}>
                    {stateDisplay} • {formatLocaleNumber(item.kmFromMumbai, language)} {t('common.km')} •{' '}
                    {item.isUnderground
                      ? t('stationPicker.underground')
                      : t('stationPicker.elevated')}
                  </Text>
                </View>

                {isSelected ? (
                  <AppIcon name="check-circle" size={22} color={COLORS.primary} />
                ) : isDisabled ? (
                  <Text style={styles.disabledLabel}>{t('stationPicker.selected')}</Text>
                ) : (
                  <AppIcon name="chevron-right" size={18} color={COLORS.controlBorder} />
                )}
              </Pressable>
            );
          }}
        />
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerTextWrap: {
    flex: 1,
    paddingRight: SPACING.md,
  },
  title: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
  },
  subtitle: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    margin: SPACING.lg,
    paddingHorizontal: SPACING.md,
    minHeight: 48,
    borderRadius: RADII.md,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.controlBorder,
  },
  searchWrapFocused: {
    borderColor: COLORS.primary,
    borderWidth: 2,
  },
  searchInput: {
    flex: 1,
    ...TYPOGRAPHY.body,
    color: COLORS.textPrimary,
  },
  list: {
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.xxl,
    gap: SPACING.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    padding: SPACING.md,
    minHeight: 64,
    borderRadius: RADII.md,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  rowSelected: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
    backgroundColor: COLORS.surfaceTint,
  },
  rowPressed: {
    backgroundColor: COLORS.surfaceSecondary,
  },
  rowDisabled: {
    opacity: 0.45,
    backgroundColor: COLORS.surfaceSecondary,
  },
  seqPill: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seqPillSelected: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  seqText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '700',
  },
  seqTextSelected: {
    color: COLORS.white,
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  stationName: {
    ...TYPOGRAPHY.h3,
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  codeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  codeBadgeSelected: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.primary,
  },
  codeText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.primary,
  },
  codeTextSelected: {
    color: COLORS.primary,
  },
  metaText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  disabledLabel: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
  },
});
